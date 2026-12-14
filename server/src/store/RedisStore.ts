import { Redis } from "ioredis";
import type { AnswerRecord, LeaderEntry, LiveState, Player, QuizMeta, Status, SubmitResult } from "../types.js";
import { INITIAL_STATE, sharedRanks, type Store } from "./Store.js";

const TTL_SECONDS = 60 * 60 * 24; // live data only needs to outlive the show; Postgres keeps the record.

/**
 * Atomic answer submission. One round trip, no race window between "is it open / on time /
 * first answer?" and "record + score it", even with many server instances.
 * KEYS: state, answers(hash), scores(zset), counts(hash)
 * ARGV: playerId, qIndex, receivedAt, graceMs, choice, points, answerJson
 */
const SUBMIT_LUA = `
local st = redis.call('HMGET', KEYS[1], 'status', 'qIndex', 'revealAt', 'endsAt')
if st[1] ~= 'question' or tonumber(st[2]) ~= tonumber(ARGV[2]) then return 'closed' end
local t = tonumber(ARGV[3])
if t < tonumber(st[3]) then return 'early' end
if t > tonumber(st[4]) + tonumber(ARGV[4]) then return 'late' end
if redis.call('HSETNX', KEYS[2], ARGV[1], ARGV[7]) == 0 then return 'duplicate' end
redis.call('HINCRBY', KEYS[4], ARGV[5], 1)
local pts = tonumber(ARGV[6])
if pts > 0 then redis.call('ZINCRBY', KEYS[3], pts, ARGV[1]) end
redis.call('EXPIRE', KEYS[2], ${TTL_SECONDS})
redis.call('EXPIRE', KEYS[4], ${TTL_SECONDS})
return 'ok'
`;

/** Compare-and-set on (status, qIndex). KEYS: state. ARGV: fromStatus, fromIdx, status, qIndex, revealAt, endsAt */
const TRANSITION_LUA = `
local st = redis.call('HMGET', KEYS[1], 'status', 'qIndex')
if st[1] ~= ARGV[1] or tonumber(st[2]) ~= tonumber(ARGV[2]) then return 0 end
redis.call('HSET', KEYS[1], 'status', ARGV[3], 'qIndex', ARGV[4], 'revealAt', ARGV[5], 'endsAt', ARGV[6])
return 1
`;

type Scripted = Redis & {
  quizSubmit(...args: (string | number)[]): Promise<string>;
  quizTransition(...args: (string | number)[]): Promise<number>;
};

const k = {
  meta: (q: string) => `quiz:${q}:meta`,
  code: (c: string) => `quizcode:${c}`,
  state: (q: string) => `quiz:${q}:state`,
  players: (q: string) => `quiz:${q}:players`,
  tokens: (q: string) => `quiz:${q}:tokens`,
  scores: (q: string) => `quiz:${q}:scores`,
  answers: (q: string, i: number) => `quiz:${q}:answers:${i}`,
  counts: (q: string, i: number) => `quiz:${q}:counts:${i}`,
};

export class RedisStore implements Store {
  private r: Scripted;
  private metaCache = new Map<string, QuizMeta>(); // quiz content is immutable once created

  constructor(redis: Redis) {
    redis.defineCommand("quizSubmit", { numberOfKeys: 4, lua: SUBMIT_LUA });
    redis.defineCommand("quizTransition", { numberOfKeys: 1, lua: TRANSITION_LUA });
    this.r = redis as Scripted;
  }

  async saveQuiz(meta: QuizMeta) {
    const s = INITIAL_STATE;
    await this.r
      .multi()
      .set(k.meta(meta.id), JSON.stringify(meta), "EX", TTL_SECONDS)
      .set(k.code(meta.code), meta.id, "EX", TTL_SECONDS)
      .hset(k.state(meta.id), { status: s.status, qIndex: s.qIndex, revealAt: s.revealAt, endsAt: s.endsAt })
      .expire(k.state(meta.id), TTL_SECONDS)
      .exec();
    this.metaCache.set(meta.id, meta);
  }
  async getQuiz(quizId: string) {
    const cached = this.metaCache.get(quizId);
    if (cached) return cached;
    const raw = await this.r.get(k.meta(quizId));
    if (!raw) return null;
    const meta = JSON.parse(raw) as QuizMeta;
    this.metaCache.set(quizId, meta);
    return meta;
  }
  async quizIdByCode(code: string) {
    return this.r.get(k.code(code));
  }
  async getState(quizId: string): Promise<LiveState> {
    const h = await this.r.hgetall(k.state(quizId));
    if (!h.status) return { ...INITIAL_STATE };
    return { status: h.status as Status, qIndex: Number(h.qIndex), revealAt: Number(h.revealAt), endsAt: Number(h.endsAt) };
  }
  async transition(quizId: string, from: { status: Status; qIndex: number }, to: LiveState) {
    const res = await this.r.quizTransition(k.state(quizId), from.status, from.qIndex, to.status, to.qIndex, to.revealAt, to.endsAt);
    return res === 1;
  }
  async addPlayer(quizId: string, p: Player) {
    await this.r
      .multi()
      .hset(k.players(quizId), p.id, JSON.stringify(p))
      .hset(k.tokens(quizId), p.token, p.id)
      .zadd(k.scores(quizId), "NX", 0, p.id)
      .expire(k.players(quizId), TTL_SECONDS)
      .expire(k.tokens(quizId), TTL_SECONDS)
      .expire(k.scores(quizId), TTL_SECONDS)
      .exec();
  }
  async playerByToken(quizId: string, token: string) {
    const id = await this.r.hget(k.tokens(quizId), token);
    if (!id) return null;
    const raw = await this.r.hget(k.players(quizId), id);
    return raw ? (JSON.parse(raw) as Player) : null;
  }
  async playerCount(quizId: string) {
    return this.r.hlen(k.players(quizId));
  }
  async recordAnswer(quizId: string, qIndex: number, playerId: string, a: AnswerRecord, graceMs: number) {
    const res = await this.r.quizSubmit(
      k.state(quizId), k.answers(quizId, qIndex), k.scores(quizId), k.counts(quizId, qIndex),
      playerId, qIndex, a.receivedAt, graceMs, a.choice, a.points, JSON.stringify(a),
    );
    return res as SubmitResult;
  }
  async getAnswer(quizId: string, qIndex: number, playerId: string) {
    const raw = await this.r.hget(k.answers(quizId, qIndex), playerId);
    return raw ? (JSON.parse(raw) as AnswerRecord) : null;
  }
  async getAllAnswers(quizId: string, qIndex: number) {
    const h = await this.r.hgetall(k.answers(quizId, qIndex));
    return new Map(Object.entries(h).map(([id, raw]) => [id, JSON.parse(raw) as AnswerRecord]));
  }
  async answerCounts(quizId: string, qIndex: number, optionCount: number) {
    const h = await this.r.hgetall(k.counts(quizId, qIndex));
    return Array.from({ length: optionCount }, (_, i) => Number(h[i] ?? 0));
  }
  async scoreAndRank(quizId: string, playerId: string) {
    const raw = await this.r.zscore(k.scores(quizId), playerId);
    if (raw === null) return { score: 0, rank: 0 };
    // Rank = 1 + players with a strictly higher score, so tied players share a rank.
    const higher = await this.r.zcount(k.scores(quizId), `(${raw}`, "+inf");
    return { score: Number(raw), rank: higher + 1 };
  }
  async leaderboard(quizId: string, limit: number): Promise<LeaderEntry[]> {
    const flat = await this.r.zrevrange(k.scores(quizId), 0, limit - 1, "WITHSCORES");
    const ids: string[] = [];
    const scores: number[] = [];
    for (let i = 0; i < flat.length; i += 2) {
      ids.push(flat[i]);
      scores.push(Number(flat[i + 1]));
    }
    if (ids.length === 0) return [];
    const raws = await this.r.hmget(k.players(quizId), ...ids);
    const ranks = sharedRanks(scores);
    return ids.map((playerId, i) => ({
      playerId,
      score: scores[i],
      rank: ranks[i],
      name: raws[i] ? (JSON.parse(raws[i]!) as Player).name : "?",
    }));
  }
}
