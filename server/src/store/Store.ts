import type { AnswerRecord, LeaderEntry, LiveState, Player, QuizMeta, Status, SubmitResult } from "../types.js";

/**
 * Hot-path state for live quizzes. Two implementations share one contract and one
 * test suite: RedisStore (production, multi-instance) and MemoryStore (tests / no-infra dev).
 *
 * The two operations that decide fairness are atomic:
 *  - recordAnswer: checks the question is open + deadline + first answer, then scores, in one step.
 *  - transition:   compare-and-set on (status, qIndex), so a question closes exactly once and a
 *                  double-clicked "next" advances exactly once.
 */
export interface Store {
  saveQuiz(meta: QuizMeta): Promise<void>;
  getQuiz(quizId: string): Promise<QuizMeta | null>;
  quizIdByCode(code: string): Promise<string | null>;

  getState(quizId: string): Promise<LiveState>;
  transition(quizId: string, from: { status: Status; qIndex: number }, to: LiveState): Promise<boolean>;

  addPlayer(quizId: string, player: Player): Promise<void>;
  playerByToken(quizId: string, token: string): Promise<Player | null>;
  playerCount(quizId: string): Promise<number>;

  recordAnswer(
    quizId: string,
    qIndex: number,
    playerId: string,
    answer: AnswerRecord,
    graceMs: number,
  ): Promise<SubmitResult>;
  getAnswer(quizId: string, qIndex: number, playerId: string): Promise<AnswerRecord | null>;
  getAllAnswers(quizId: string, qIndex: number): Promise<Map<string, AnswerRecord>>;
  answerCounts(quizId: string, qIndex: number, optionCount: number): Promise<number[]>;

  scoreAndRank(quizId: string, playerId: string): Promise<{ score: number; rank: number }>;
  leaderboard(quizId: string, limit: number): Promise<LeaderEntry[]>;
}

export const INITIAL_STATE: LiveState = { status: "lobby", qIndex: -1, revealAt: 0, endsAt: 0 };

/**
 * Competition ranking ("1224"): equal scores share a rank, and the next rank skips ahead.
 * `scores` must be sorted highest first and start at the top of the leaderboard.
 */
export function sharedRanks(scores: number[]): number[] {
  const ranks: number[] = [];
  scores.forEach((score, i) => ranks.push(i > 0 && score === scores[i - 1] ? ranks[i - 1] : i + 1));
  return ranks;
}
