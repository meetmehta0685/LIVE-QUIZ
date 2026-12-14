import { randomBytes, randomUUID } from "node:crypto";
import type { Timing } from "../config.js";
import type { Repository } from "../persistence/Repository.js";
import type { Store } from "../store/Store.js";
import { DEFAULT_TIME_LIMIT_SEC, type LeaderEntry, type LiveState, type Player, type PublicQuestion, type Question, type QuizMeta, type RevealPayload, type SubmitResult } from "../types.js";
import { scoreAnswer } from "./scoring.js";

export class QuizError extends Error {
  constructor(public code: "not_found" | "forbidden" | "conflict" | "invalid", message: string) {
    super(message);
  }
}

/** Outbound events. The socket layer implements this; tests use a recorder. */
export interface Broadcaster {
  question(quizId: string, e: { state: LiveState; question: PublicQuestion; serverNow: number }): void;
  reveal(quizId: string, e: RevealPayload): void;
  ended(quizId: string, e: { leaderboard: LeaderEntry[] }): void;
  answerReceived(quizId: string): void;
  playerJoined(quizId: string): void;
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const LEADERBOARD_SIZE = 10;

export interface EngineOptions {
  timing: Timing;
  now?: () => number;
  /** Close questions automatically on a server timer (off in unit tests, which drive the clock). */
  autoClose?: boolean;
}

/**
 * The quiz rules. Stateless apart from local close timers: all game state lives in the Store,
 * so any instance can serve any player, and a restarted instance recovers lazily (see closeIfOverdue).
 */
export class QuizEngine {
  private timers = new Map<string, NodeJS.Timeout>();
  private now: () => number;
  private timing: Timing;
  private autoClose: boolean;

  constructor(private store: Store, private repo: Repository, private bus: Broadcaster, opts: EngineOptions) {
    this.now = opts.now ?? Date.now;
    this.timing = opts.timing;
    this.autoClose = opts.autoClose ?? true;
  }

  // ---------- setup ----------

  async createQuiz(title: string, questions: Question[]): Promise<QuizMeta> {
    let code = "";
    for (let attempt = 0; attempt < 10; attempt++) {
      code = Array.from(randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
      if (!(await this.store.quizIdByCode(code))) break;
    }
    const meta: QuizMeta = {
      id: randomUUID(),
      code,
      title,
      hostToken: randomBytes(24).toString("base64url"),
      questions,
      createdAt: this.now(),
    };
    await this.repo.saveQuiz(meta);
    await this.store.saveQuiz(meta);
    return meta;
  }

  async findByCode(code: string): Promise<QuizMeta> {
    const id = await this.store.quizIdByCode(code.trim().toUpperCase());
    const meta = id ? await this.store.getQuiz(id) : null;
    if (!meta) throw new QuizError("not_found", "No quiz with that code");
    return meta;
  }

  async join(quizId: string, name: string): Promise<Player> {
    const meta = await this.requireQuiz(quizId);
    const state = await this.store.getState(meta.id);
    if (state.status === "ended") throw new QuizError("conflict", "This quiz has ended");
    const player: Player = { id: randomUUID(), name, token: randomBytes(24).toString("base64url") };
    await this.store.addPlayer(meta.id, player);
    this.bus.playerJoined(meta.id);
    return player;
  }

  async authPlayer(quizId: string, token: string): Promise<Player> {
    const p = await this.store.playerByToken(quizId, token);
    if (!p) throw new QuizError("forbidden", "Unknown player session");
    return p;
  }

  async authHost(quizId: string, hostToken: string): Promise<QuizMeta> {
    const meta = await this.requireQuiz(quizId);
    if (meta.hostToken !== hostToken) throw new QuizError("forbidden", "Not the host of this quiz");
    return meta;
  }

  // ---------- host flow ----------

  /** Lobby -> Q1, or reveal of Qn -> Qn+1 (or the end, after the last question). */
  async advance(quizId: string, hostToken: string): Promise<LiveState> {
    const meta = await this.authHost(quizId, hostToken);
    const state = await this.store.getState(quizId);
    if (state.status === "question") throw new QuizError("conflict", "The current question is still open");
    if (state.status === "ended") throw new QuizError("conflict", "The quiz has ended");

    const next = state.status === "lobby" ? 0 : state.qIndex + 1;
    if (next >= meta.questions.length) {
      await this.finish(meta, state);
      return this.store.getState(quizId);
    }

    const now = this.now();
    const revealAt = now + this.timing.leadMs;
    const windowMs = (meta.questions[next].timeLimitSec ?? DEFAULT_TIME_LIMIT_SEC) * 1000;
    const to: LiveState = { status: "question", qIndex: next, revealAt, endsAt: revealAt + windowMs };
    // CAS: two concurrent "next" clicks (or two server instances) advance exactly once.
    if (!(await this.store.transition(quizId, state, to))) throw new QuizError("conflict", "State changed, try again");

    this.bus.question(quizId, { state: to, question: publicQuestion(meta, next), serverNow: now });
    if (this.autoClose) {
      const delay = to.endsAt + this.timing.graceMs - now + 25;
      this.timers.set(quizId, setTimeout(() => void this.closeQuestion(quizId, next).catch(logError), delay));
    }
    return to;
  }

  async end(quizId: string, hostToken: string) {
    const meta = await this.authHost(quizId, hostToken);
    let state = await this.store.getState(quizId);
    if (state.status === "question") {
      await this.closeQuestion(quizId, state.qIndex);
      state = await this.store.getState(quizId);
    }
    if (state.status !== "ended") await this.finish(meta, state);
  }

  /** Closes question qIndex exactly once (CAS), then reveals the answer and leaderboard. */
  async closeQuestion(quizId: string, qIndex: number): Promise<RevealPayload | null> {
    const state = await this.store.getState(quizId);
    if (state.status !== "question" || state.qIndex !== qIndex) return null;
    if (!(await this.store.transition(quizId, state, { ...state, status: "reveal" }))) return null;
    clearTimeout(this.timers.get(quizId));
    this.timers.delete(quizId);

    const meta = await this.requireQuiz(quizId);
    const payload = await this.revealPayload(meta, qIndex);
    this.bus.reveal(quizId, payload);

    // Write-behind: durable answer log, off the hot path. Idempotent insert, so a retry is safe.
    this.store
      .getAllAnswers(quizId, qIndex)
      .then((answers) => this.repo.saveAnswers(quizId, qIndex, answers))
      .catch(logError);
    return payload;
  }

  /** Lazy recovery: if the instance that owned a close timer died, the next reader closes it. */
  async closeIfOverdue(quizId: string) {
    const s = await this.store.getState(quizId);
    if (s.status === "question" && this.now() > s.endsAt + this.timing.graceMs) await this.closeQuestion(quizId, s.qIndex);
  }

  // ---------- player flow ----------

  async submit(quizId: string, playerId: string, qIndex: number, choice: number): Promise<SubmitResult> {
    const receivedAt = this.now(); // server clock is the only clock that counts
    const meta = await this.requireQuiz(quizId);
    const q = meta.questions[qIndex];
    if (!q || !Number.isInteger(choice) || choice < 0 || choice >= q.options.length) {
      throw new QuizError("invalid", "Invalid answer");
    }
    const state = await this.store.getState(quizId);
    const correct = choice === q.correctIndex;
    // The answer window is per question, so the speed bonus is scaled to it.
    const points = scoreAnswer(correct, receivedAt, state.revealAt, state.endsAt - state.revealAt);
    // The store re-checks status/qIndex/deadline/duplicate atomically with the write.
    const result = await this.store.recordAnswer(quizId, qIndex, playerId, { choice, receivedAt, points, correct }, this.timing.graceMs);
    if (result === "ok") this.bus.answerReceived(quizId);
    return result;
  }

  /** Everything a (re)connecting player needs to pick up exactly where they left off. */
  async playerView(quizId: string, player: Player) {
    await this.closeIfOverdue(quizId);
    const meta = await this.requireQuiz(quizId);
    const state = await this.store.getState(quizId);
    const [me, leaderboard] = await Promise.all([
      this.store.scoreAndRank(quizId, player.id),
      this.store.leaderboard(quizId, LEADERBOARD_SIZE),
    ]);
    const hasQuestion = state.status === "question" || state.status === "reveal";
    const answer = hasQuestion ? await this.store.getAnswer(quizId, state.qIndex, player.id) : null;
    return {
      quiz: { id: meta.id, title: meta.title, code: meta.code, total: meta.questions.length },
      me: { playerId: player.id, name: player.name, ...me },
      state,
      serverNow: this.now(),
      question: hasQuestion ? publicQuestion(meta, state.qIndex) : null,
      // Points (and so correctness) are hidden until the question closes.
      myAnswer: answer ? { choice: answer.choice, points: state.status === "reveal" ? answer.points : null } : null,
      reveal: state.status === "reveal" ? await this.revealPayload(meta, state.qIndex) : null,
      leaderboard,
    };
  }

  async playerResult(quizId: string, playerId: string, qIndex: number) {
    const [answer, me] = await Promise.all([
      this.store.getAnswer(quizId, qIndex, playerId),
      this.store.scoreAndRank(quizId, playerId),
    ]);
    return { qIndex, choice: answer?.choice ?? null, points: answer?.points ?? 0, ...me };
  }

  async hostView(quizId: string, hostToken: string) {
    await this.closeIfOverdue(quizId);
    const meta = await this.authHost(quizId, hostToken);
    const state = await this.store.getState(quizId);
    const hasQuestion = state.status === "question" || state.status === "reveal";
    const [players, leaderboard, counts] = await Promise.all([
      this.store.playerCount(quizId),
      this.store.leaderboard(quizId, LEADERBOARD_SIZE),
      hasQuestion ? this.store.answerCounts(quizId, state.qIndex, meta.questions[state.qIndex].options.length) : [],
    ]);
    return {
      quiz: { id: meta.id, title: meta.title, code: meta.code, total: meta.questions.length, questions: meta.questions },
      state,
      serverNow: this.now(),
      players,
      answered: counts.reduce((a, b) => a + b, 0),
      reveal: state.status === "reveal" ? await this.revealPayload(meta, state.qIndex) : null,
      leaderboard,
    };
  }

  async liveStats(quizId: string) {
    const meta = await this.requireQuiz(quizId);
    const state = await this.store.getState(quizId);
    const players = await this.store.playerCount(quizId);
    if (state.status !== "question") return { players, answered: 0 };
    const counts = await this.store.answerCounts(quizId, state.qIndex, meta.questions[state.qIndex].options.length);
    return { players, answered: counts.reduce((a, b) => a + b, 0) };
  }

  // ---------- internals ----------

  private async finish(meta: QuizMeta, from: LiveState) {
    if (!(await this.store.transition(meta.id, from, { ...from, status: "ended" }))) return;
    const full = await this.store.leaderboard(meta.id, 100_000);
    this.bus.ended(meta.id, { leaderboard: full.slice(0, LEADERBOARD_SIZE) });
    this.repo.saveResults(meta.id, full).catch(logError);
  }

  private async revealPayload(meta: QuizMeta, qIndex: number): Promise<RevealPayload> {
    const q = meta.questions[qIndex];
    const [counts, leaderboard] = await Promise.all([
      this.store.answerCounts(meta.id, qIndex, q.options.length),
      this.store.leaderboard(meta.id, LEADERBOARD_SIZE),
    ]);
    return {
      qIndex,
      correctIndex: q.correctIndex,
      explanation: q.explanation,
      source: q.source,
      counts,
      answered: counts.reduce((a, b) => a + b, 0),
      leaderboard,
      isLast: qIndex === meta.questions.length - 1,
    };
  }

  private async requireQuiz(quizId: string) {
    const meta = await this.store.getQuiz(quizId);
    if (!meta) throw new QuizError("not_found", "Quiz not found");
    return meta;
  }
}

export function publicQuestion(meta: QuizMeta, index: number): PublicQuestion {
  const q = meta.questions[index];
  return { index, total: meta.questions.length, text: q.text, options: q.options };
}

function logError(err: unknown) {
  console.error("[engine]", err);
}
