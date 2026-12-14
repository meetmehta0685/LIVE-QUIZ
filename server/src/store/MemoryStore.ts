import type { AnswerRecord, LeaderEntry, LiveState, Player, QuizMeta, Status, SubmitResult } from "../types.js";
import { INITIAL_STATE, sharedRanks, type Store } from "./Store.js";

interface QuizData {
  meta: QuizMeta;
  state: LiveState;
  players: Map<string, Player>;
  tokens: Map<string, string>;
  scores: Map<string, number>;
  answers: Map<number, Map<string, AnswerRecord>>;
  counts: Map<number, number[]>;
}

/**
 * Single-process store. Every method body runs synchronously before its first await,
 * so check-then-write sequences are atomic under Node's event loop, mirroring the Lua scripts.
 */
export class MemoryStore implements Store {
  private quizzes = new Map<string, QuizData>();
  private codes = new Map<string, string>();

  private q(quizId: string): QuizData {
    const d = this.quizzes.get(quizId);
    if (!d) throw new Error(`unknown quiz ${quizId}`);
    return d;
  }

  async saveQuiz(meta: QuizMeta) {
    this.quizzes.set(meta.id, {
      meta,
      state: { ...INITIAL_STATE },
      players: new Map(),
      tokens: new Map(),
      scores: new Map(),
      answers: new Map(),
      counts: new Map(),
    });
    this.codes.set(meta.code, meta.id);
  }
  async getQuiz(quizId: string) {
    return this.quizzes.get(quizId)?.meta ?? null;
  }
  async quizIdByCode(code: string) {
    return this.codes.get(code) ?? null;
  }
  async getState(quizId: string) {
    return { ...this.q(quizId).state };
  }
  async transition(quizId: string, from: { status: Status; qIndex: number }, to: LiveState) {
    const d = this.q(quizId);
    if (d.state.status !== from.status || d.state.qIndex !== from.qIndex) return false;
    d.state = { ...to };
    return true;
  }
  async addPlayer(quizId: string, player: Player) {
    const d = this.q(quizId);
    d.players.set(player.id, player);
    d.tokens.set(player.token, player.id);
    if (!d.scores.has(player.id)) d.scores.set(player.id, 0);
  }
  async playerByToken(quizId: string, token: string) {
    const d = this.quizzes.get(quizId);
    const id = d?.tokens.get(token);
    return id ? (d!.players.get(id) ?? null) : null;
  }
  async playerCount(quizId: string) {
    return this.q(quizId).players.size;
  }
  async recordAnswer(quizId: string, qIndex: number, playerId: string, a: AnswerRecord, graceMs: number): Promise<SubmitResult> {
    const d = this.q(quizId);
    const s = d.state;
    if (s.status !== "question" || s.qIndex !== qIndex) return "closed";
    if (a.receivedAt < s.revealAt) return "early";
    if (a.receivedAt > s.endsAt + graceMs) return "late";
    let byPlayer = d.answers.get(qIndex);
    if (!byPlayer) d.answers.set(qIndex, (byPlayer = new Map()));
    if (byPlayer.has(playerId)) return "duplicate";
    byPlayer.set(playerId, a);
    const counts = d.counts.get(qIndex) ?? [];
    counts[a.choice] = (counts[a.choice] ?? 0) + 1;
    d.counts.set(qIndex, counts);
    if (a.points > 0) d.scores.set(playerId, (d.scores.get(playerId) ?? 0) + a.points);
    return "ok";
  }
  async getAnswer(quizId: string, qIndex: number, playerId: string) {
    return this.q(quizId).answers.get(qIndex)?.get(playerId) ?? null;
  }
  async getAllAnswers(quizId: string, qIndex: number) {
    return new Map(this.q(quizId).answers.get(qIndex) ?? []);
  }
  async answerCounts(quizId: string, qIndex: number, optionCount: number) {
    const c = this.q(quizId).counts.get(qIndex) ?? [];
    return Array.from({ length: optionCount }, (_, i) => c[i] ?? 0);
  }
  private sorted(d: QuizData) {
    // Same ordering as Redis ZREVRANGE: score desc, then member desc.
    return [...d.scores.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? 1 : -1));
  }
  async scoreAndRank(quizId: string, playerId: string) {
    const d = this.q(quizId);
    const score = d.scores.get(playerId);
    if (score === undefined) return { score: 0, rank: 0 };
    let higher = 0;
    for (const s of d.scores.values()) if (s > score) higher++;
    return { score, rank: higher + 1 };
  }
  async leaderboard(quizId: string, limit: number): Promise<LeaderEntry[]> {
    const d = this.q(quizId);
    const top = this.sorted(d).slice(0, limit);
    const ranks = sharedRanks(top.map(([, score]) => score));
    return top.map(([playerId, score], i) => ({ playerId, score, rank: ranks[i], name: d.players.get(playerId)?.name ?? "?" }));
  }
}
