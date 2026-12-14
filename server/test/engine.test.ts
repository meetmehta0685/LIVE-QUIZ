import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { QuizEngine, type Broadcaster } from "../src/engine/QuizEngine.js";
import { scoreAnswer } from "../src/engine/scoring.js";
import { NoopRepository } from "../src/persistence/Repository.js";
import { MemoryStore } from "../src/store/MemoryStore.js";
import { RedisStore } from "../src/store/RedisStore.js";
import type { Store } from "../src/store/Store.js";
import type { Question } from "../src/types.js";

const timing = { leadMs: 1_500, graceMs: 300 };

const QUESTIONS: Question[] = [
  { text: "2 + 2 = ?", options: ["3", "4", "5", "6"], correctIndex: 1 },
  { text: "Capital of France?", options: ["Paris", "Rome", "Madrid", "Berlin"], correctIndex: 0 },
  { text: "Long one: 3 x 3 = ?", options: ["6", "9", "12", "33"], correctIndex: 1 },
  { text: "Quick one: 1 + 1 = ?", options: ["1", "2", "3", "11"], correctIndex: 1 },
];

function recorder() {
  const events: { type: string; payload?: unknown }[] = [];
  const bus: Broadcaster = {
    question: (_q, p) => events.push({ type: "question", payload: p }),
    reveal: (_q, p) => events.push({ type: "reveal", payload: p }),
    ended: (_q, p) => events.push({ type: "ended", payload: p }),
    answerReceived: () => {},
    playerJoined: () => {},
  };
  return { bus, events };
}

// Run the whole suite against both stores: the Lua scripts must behave exactly like the reference.
const redisUrl = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
let redis: Redis | null = null;
try {
  const probe = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
  await probe.connect();
  await probe.ping();
  redis = probe;
} catch {
  console.warn(`Redis not reachable at ${redisUrl}: running MemoryStore suite only`);
}
afterAll(async () => {
  await redis?.quit();
});

const stores: [string, () => Store][] = [["MemoryStore", () => new MemoryStore()]];
if (redis) stores.push(["RedisStore", () => new RedisStore(redis!)]);

describe.each(stores)("QuizEngine on %s", (_name, makeStore) => {
  let t: number;
  let engine: QuizEngine;
  let events: ReturnType<typeof recorder>["events"];
  let quizId: string;
  let hostToken: string;

  beforeEach(async () => {
    t = 1_700_000_000_000;
    const rec = recorder();
    events = rec.events;
    engine = new QuizEngine(makeStore(), new NoopRepository(), rec.bus, { timing, now: () => t, autoClose: false });
    const meta = await engine.createQuiz("Test", QUESTIONS);
    quizId = meta.id;
    hostToken = meta.hostToken;
  });

  async function openFirstQuestion() {
    const state = await engine.advance(quizId, hostToken);
    t = state.revealAt; // the moment everyone sees the question
    return state;
  }

  it("scores correct answers by speed and wrong answers as zero", async () => {
    const fast = await engine.join(quizId, "fast");
    const slow = await engine.join(quizId, "slow");
    const wrong = await engine.join(quizId, "wrong");
    await openFirstQuestion();

    t += 1_000;
    expect(await engine.submit(quizId, fast.id, 0, 1)).toBe("ok");
    t += 7_000;
    expect(await engine.submit(quizId, slow.id, 0, 1)).toBe("ok");
    expect(await engine.submit(quizId, wrong.id, 0, 0)).toBe("ok");

    const reveal = await engine.closeQuestion(quizId, 0);
    expect(reveal!.correctIndex).toBe(1);
    expect(reveal!.counts).toEqual([1, 2, 0, 0]);
    const [first, second, third] = reveal!.leaderboard;
    expect(first.name).toBe("fast");
    expect(first.score).toBe(scoreAnswer(true, 1_000, 0, 10_000)); // 950
    expect(second.name).toBe("slow");
    expect(second.score).toBe(600); // answered at 8s
    expect(third.score).toBe(0);
  });

  it("accepts only the first answer from a player", async () => {
    const p = await engine.join(quizId, "p");
    await openFirstQuestion();
    expect(await engine.submit(quizId, p.id, 0, 1)).toBe("ok");
    expect(await engine.submit(quizId, p.id, 0, 1)).toBe("duplicate");
    expect(await engine.submit(quizId, p.id, 0, 2)).toBe("duplicate");
    const r = await engine.playerResult(quizId, p.id, 0);
    expect(r.choice).toBe(1);
    expect(r.score).toBe(1000);
  });

  it("under 200 simultaneous submissions from one player, exactly one wins and scores once", async () => {
    const p = await engine.join(quizId, "spammer");
    await openFirstQuestion();
    const results = await Promise.all(Array.from({ length: 200 }, (_, i) => engine.submit(quizId, p.id, 0, i % 4)));
    expect(results.filter((r) => r === "ok")).toHaveLength(1);
    expect(results.filter((r) => r === "duplicate")).toHaveLength(199);
    const counts = (await engine.closeQuestion(quizId, 0))!.counts;
    expect(counts.reduce((a, b) => a + b, 0)).toBe(1);
  });

  it("many players answering at once are all counted", async () => {
    const players = await Promise.all(Array.from({ length: 300 }, (_, i) => engine.join(quizId, `p${i}`)));
    await openFirstQuestion();
    const results = await Promise.all(players.map((p) => engine.submit(quizId, p.id, 0, 1)));
    expect(results.every((r) => r === "ok")).toBe(true);
    expect((await engine.closeQuestion(quizId, 0))!.answered).toBe(300);
  });

  it("rejects answers after the deadline, allowing only the small network grace", async () => {
    const onTime = await engine.join(quizId, "on-time");
    const late = await engine.join(quizId, "late");
    const state = await openFirstQuestion();
    t = state.endsAt + timing.graceMs; // in flight at the buzzer
    expect(await engine.submit(quizId, onTime.id, 0, 1)).toBe("ok");
    t += 1;
    expect(await engine.submit(quizId, late.id, 0, 1)).toBe("late");
  });

  it("rejects answers before the question is revealed", async () => {
    const p = await engine.join(quizId, "eager");
    const state = await engine.advance(quizId, hostToken);
    t = state.revealAt - 1;
    expect(await engine.submit(quizId, p.id, 0, 1)).toBe("early");
  });

  it("rejects answers once the question is closed, and for any other question", async () => {
    const p = await engine.join(quizId, "p");
    await openFirstQuestion();
    expect(await engine.submit(quizId, p.id, 1, 0)).toBe("closed"); // not the open question
    await engine.closeQuestion(quizId, 0);
    expect(await engine.submit(quizId, p.id, 0, 1)).toBe("closed");
  });

  it("closes a question exactly once even if the timer and recovery race", async () => {
    await openFirstQuestion();
    const results = await Promise.all([engine.closeQuestion(quizId, 0), engine.closeQuestion(quizId, 0), engine.closeQuestion(quizId, 0)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(events.filter((e) => e.type === "reveal")).toHaveLength(1);
  });

  it("advances exactly once when the host double-clicks next", async () => {
    const results = await Promise.allSettled([engine.advance(quizId, hostToken), engine.advance(quizId, hostToken)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(events.filter((e) => e.type === "question")).toHaveLength(1);
  });

  it("refuses host actions without the host token, and next while a question is open", async () => {
    await expect(engine.advance(quizId, "nope")).rejects.toThrow(/host/);
    await openFirstQuestion();
    await expect(engine.advance(quizId, hostToken)).rejects.toThrow(/still open/);
  });

  it("never sends the correct answer while the question is open", async () => {
    const p = await engine.join(quizId, "p");
    await openFirstQuestion();
    await engine.submit(quizId, p.id, 0, 1);
    const questionEvent = JSON.stringify(events.find((e) => e.type === "question"));
    expect(questionEvent).not.toContain("correctIndex");
    const view = await engine.playerView(quizId, p);
    expect(view.myAnswer).toEqual({ choice: 1, points: null }); // points would reveal correctness
    expect(view.reveal).toBeNull();
  });

  it("a reconnecting player resumes with their score, the open question and their locked answer", async () => {
    const p = await engine.join(quizId, "flaky");
    await openFirstQuestion();
    t += 2_000;
    await engine.submit(quizId, p.id, 0, 1);
    await engine.closeQuestion(quizId, 0);
    const q2 = await engine.advance(quizId, hostToken);
    t = q2.revealAt + 500;
    await engine.submit(quizId, p.id, 1, 0);
    // ...phone drops here, comes back with its token...
    const resumed = await engine.authPlayer(quizId, p.token);
    const view = await engine.playerView(quizId, resumed);
    expect(view.me.score).toBe(900 + 975); // Q1 at 2s, Q2 at 0.5s
    expect(view.state.status).toBe("question");
    expect(view.question!.index).toBe(1);
    expect(view.myAnswer!.choice).toBe(0);
    await expect(engine.authPlayer(quizId, "forged-token")).rejects.toThrow();
  });

  it("recovers an overdue question when the server that owned its timer is gone", async () => {
    const p = await engine.join(quizId, "p");
    const state = await openFirstQuestion();
    t = state.endsAt + timing.graceMs + 1;
    const view = await engine.playerView(quizId, p); // any reader triggers the close
    expect(view.state.status).toBe("reveal");
    expect(view.reveal!.correctIndex).toBe(1);
  });

  async function openQuestion(index: number) {
    for (let i = 0; i < index; i++) {
      const s = await engine.advance(quizId, hostToken);
      t = s.revealAt;
      await engine.closeQuestion(quizId, i);
    }
    const state = await engine.advance(quizId, hostToken);
    t = state.revealAt;
    return state;
  }

  it("gives every question the same 10 s window", async () => {
    const p = await engine.join(quizId, "p");
    const late = await engine.join(quizId, "late");
    const state = await openQuestion(2);
    expect(state.endsAt - state.revealAt).toBe(10_000);
    t = state.revealAt + 5_000; // halfway through the window
    expect(await engine.submit(quizId, p.id, 2, 1)).toBe("ok");
    expect((await engine.playerResult(quizId, p.id, 2)).points).toBe(750);
    t = state.revealAt + 11_000;
    expect(await engine.submit(quizId, late.id, 2, 1)).toBe("late");
  });

  it("gives tied scores the same rank and skips the next one", async () => {
    const a = await engine.join(quizId, "a");
    const b = await engine.join(quizId, "b");
    const c = await engine.join(quizId, "c");
    const d = await engine.join(quizId, "d");
    const state = await openFirstQuestion();
    t = state.revealAt + 1_000;
    await engine.submit(quizId, a.id, 0, 1);
    await engine.submit(quizId, b.id, 0, 1); // same instant as a: same points
    t = state.revealAt + 4_000;
    await engine.submit(quizId, c.id, 0, 1);
    await engine.submit(quizId, d.id, 0, 0); // wrong
    await engine.closeQuestion(quizId, 0);

    const board = (await engine.hostView(quizId, hostToken)).leaderboard;
    expect(board.map((e) => e.rank)).toEqual([1, 1, 3, 4]);
    expect(board[0].score).toBe(board[1].score);
    expect((await engine.playerResult(quizId, a.id, 0)).rank).toBe(1);
    expect((await engine.playerResult(quizId, b.id, 0)).rank).toBe(1);
    expect((await engine.playerResult(quizId, c.id, 0)).rank).toBe(3);
    expect((await engine.playerResult(quizId, d.id, 0)).rank).toBe(4);
  });

  it("ends after the last question with a final leaderboard", async () => {
    const p = await engine.join(quizId, "p");
    for (let i = 0; i < QUESTIONS.length; i++) {
      const s = await engine.advance(quizId, hostToken);
      t = s.revealAt;
      await engine.submit(quizId, p.id, i, QUESTIONS[i].correctIndex);
      await engine.closeQuestion(quizId, i);
    }
    await engine.advance(quizId, hostToken);
    expect((await engine.hostView(quizId, hostToken)).state.status).toBe("ended");
    expect(events.at(-1)!.type).toBe("ended");
    await expect(engine.join(quizId, "latecomer")).rejects.toThrow(/ended/);
  });
});
