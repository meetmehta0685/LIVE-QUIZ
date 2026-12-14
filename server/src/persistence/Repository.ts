import pg from "pg";
import type { AnswerRecord, LeaderEntry, QuizMeta } from "../types.js";

/**
 * Durable record of every quiz, answer and result. Written behind the hot path
 * (after a question closes), never during the 10-second window, so Postgres is not
 * on the critical path for 100k concurrent answers.
 */
export interface Repository {
  init(): Promise<void>;
  saveQuiz(meta: QuizMeta): Promise<void>;
  saveAnswers(quizId: string, qIndex: number, answers: Map<string, AnswerRecord>): Promise<void>;
  saveResults(quizId: string, board: LeaderEntry[]): Promise<void>;
}

export class NoopRepository implements Repository {
  async init() {}
  async saveQuiz() {}
  async saveAnswers() {}
  async saveResults() {}
}

export class PgRepository implements Repository {
  constructor(private pool: pg.Pool) {}

  async init() {
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS quizzes (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL,
        title TEXT NOT NULL,
        questions JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        ended_at TIMESTAMPTZ
      );
      CREATE TABLE IF NOT EXISTS answers (
        quiz_id TEXT NOT NULL REFERENCES quizzes(id),
        q_index INT NOT NULL,
        player_id TEXT NOT NULL,
        choice INT NOT NULL,
        correct BOOLEAN NOT NULL,
        points INT NOT NULL,
        received_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (quiz_id, q_index, player_id)
      );
      CREATE TABLE IF NOT EXISTS results (
        quiz_id TEXT NOT NULL REFERENCES quizzes(id),
        player_id TEXT NOT NULL,
        name TEXT NOT NULL,
        score INT NOT NULL,
        rank INT NOT NULL,
        PRIMARY KEY (quiz_id, player_id)
      );
    `);
  }

  async saveQuiz(m: QuizMeta) {
    // Host token deliberately not persisted.
    await this.pool.query(
      `INSERT INTO quizzes (id, code, title, questions, created_at) VALUES ($1,$2,$3,$4,to_timestamp($5/1000.0))
       ON CONFLICT (id) DO NOTHING`,
      [m.id, m.code, m.title, JSON.stringify(m.questions), m.createdAt],
    );
  }

  async saveAnswers(quizId: string, qIndex: number, answers: Map<string, AnswerRecord>) {
    if (answers.size === 0) return;
    const ids: string[] = [], choices: number[] = [], correct: boolean[] = [], points: number[] = [], at: number[] = [];
    for (const [id, a] of answers) {
      ids.push(id); choices.push(a.choice); correct.push(a.correct); points.push(a.points); at.push(a.receivedAt);
    }
    // One batched, idempotent insert per question (safe to retry).
    await this.pool.query(
      `INSERT INTO answers (quiz_id, q_index, player_id, choice, correct, points, received_at)
       SELECT $1, $2, u.pid, u.choice, u.correct, u.points, to_timestamp(u.at/1000.0)
       FROM unnest($3::text[], $4::int[], $5::bool[], $6::int[], $7::float8[]) AS u(pid, choice, correct, points, at)
       ON CONFLICT DO NOTHING`,
      [quizId, qIndex, ids, choices, correct, points, at],
    );
  }

  async saveResults(quizId: string, board: LeaderEntry[]) {
    await this.pool.query(
      `INSERT INTO results (quiz_id, player_id, name, score, rank)
       SELECT $1, u.pid, u.name, u.score, u.rank
       FROM unnest($2::text[], $3::text[], $4::int[], $5::int[]) AS u(pid, name, score, rank)
       ON CONFLICT (quiz_id, player_id) DO UPDATE SET score = EXCLUDED.score, rank = EXCLUDED.rank`,
      [quizId, board.map((b) => b.playerId), board.map((b) => b.name), board.map((b) => b.score), board.map((b) => b.rank)],
    );
    await this.pool.query(`UPDATE quizzes SET ended_at = now() WHERE id = $1`, [quizId]);
  }
}
