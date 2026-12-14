/**
 * End-to-end load test against a running server, over real WebSockets.
 *   npm run loadtest -- [players=500] [url=http://localhost:4000]
 *
 * Creates a quiz, joins N players, opens a question, and has every player answer at once,
 * each sending its answer 3 times (simulating a flaky phone's retries). It then checks that
 * exactly N answers were accepted, every duplicate was rejected, and the leaderboard is
 * consistent. Then it drops and reconnects a slice of players and checks they keep their score.
 */
import { io, type Socket } from "socket.io-client";

const N = Number(process.argv[2] ?? 500);
const URL = process.argv[3] ?? "http://localhost:4000";

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(URL + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}
const connect = () =>
  new Promise<Socket>((resolve, reject) => {
    const s = io(URL, { transports: ["websocket"], forceNew: true });
    s.once("connect", () => resolve(s));
    s.once("connect_error", reject);
  });
const ack = async <T>(s: Socket, ev: string, payload: unknown): Promise<T> => {
  const r = await s.timeout(15_000).emitWithAck(ev, payload);
  if (!r.ok) throw new Error(`${ev}: ${r.message}`);
  return r.data;
};

async function main() {
  console.log(`Load test: ${N} players against ${URL}`);
  const quiz = await post<{ quizId: string; code: string; hostToken: string }>("/api/quizzes", {
    title: "Load test",
    questions: [
      { text: "Load question one?", options: ["a", "b", "c", "d"], correctIndex: 2 },
      { text: "Load question two?", options: ["a", "b", "c", "d"], correctIndex: 0 },
    ],
  });

  const host = await connect();
  await ack(host, "host:attach", { quizId: quiz.quizId, hostToken: quiz.hostToken });

  let t = Date.now();
  // Join in waves of 100: a single machine opening thousands of sockets in the same millisecond
  // overflows the OS listen backlog (macOS default 128), which real, staggered joins never do.
  const players: { playerId: string; token: string; s: Socket }[] = [];
  for (let start = 0; start < N; start += 100) {
    const wave = await Promise.all(
      Array.from({ length: Math.min(100, N - start) }, async (_, j) => {
        const p = await post<{ playerId: string; token: string }>(`/api/quizzes/${quiz.code}/join`, { name: `bot${start + j}` });
        const s = await connect();
        await ack(s, "player:resume", { quizId: quiz.quizId, token: p.token });
        return { ...p, s };
      }),
    );
    players.push(...wave);
  }
  console.log(`  joined + connected ${N} players in ${Date.now() - t}ms`);

  const questionArrived = Promise.all(players.map((p) => new Promise<{ state: { revealAt: number; qIndex: number } }>((r) => p.s.once("question", r))));
  await ack(host, "host:next", {});
  const events = await questionArrived;
  const { revealAt, qIndex } = events[0].state;
  await new Promise((r) => setTimeout(r, Math.max(0, revealAt - Date.now()) + 50));

  t = Date.now();
  const latencies: number[] = [];
  const results = (
    await Promise.all(
      players.map(async (p, i) => {
        const choice = i % 4;
        const sends = Array.from({ length: 3 }, async () => {
          const start = Date.now();
          const r = await ack<{ result: string }>(p.s, "answer:submit", { qIndex, choice });
          latencies.push(Date.now() - start);
          return r.result;
        });
        return Promise.all(sends);
      }),
    )
  ).flat();
  const elapsed = Date.now() - t;
  const tally = results.reduce<Record<string, number>>((acc, r) => ((acc[r] = (acc[r] ?? 0) + 1), acc), {});
  latencies.sort((a, b) => a - b);
  const pct = (p: number) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * p))];
  console.log(`  ${results.length} submissions in ${elapsed}ms: ${JSON.stringify(tally)}`);
  console.log(`  ack latency p50=${pct(0.5)}ms p95=${pct(0.95)}ms p99=${pct(0.99)}ms`);

  const reveal = await new Promise<{ answered: number; counts: number[]; leaderboard: { score: number }[] }>((r) => host.once("reveal", r));
  console.log(`  reveal: answered=${reveal.answered} counts=${JSON.stringify(reveal.counts)}`);

  // Reconnect a slice of players: their score must survive a dropped connection.
  const sample = players.slice(0, Math.min(50, N));
  const before = await Promise.all(sample.map((p) => ack<{ me: { score: number } }>(p.s, "player:resume", { quizId: quiz.quizId, token: p.token })));
  sample.forEach((p) => p.s.disconnect());
  const after = await Promise.all(
    sample.map(async (p) => {
      const s = await connect();
      p.s = s;
      return ack<{ me: { score: number } }>(s, "player:resume", { quizId: quiz.quizId, token: p.token });
    }),
  );
  const scoresKept = before.every((b, i) => b.me.score === after[i].me.score);

  const checks = {
    "exactly one accepted answer per player": tally.ok === N,
    "every retry rejected as duplicate": tally.duplicate === 2 * N,
    "no late/closed rejections": !tally.late && !tally.closed,
    "reveal counted every player once": reveal.answered === N,
    "correct answers scored": reveal.leaderboard[0].score > 0,
    "reconnected players kept their score": scoresKept,
  };
  for (const [name, ok] of Object.entries(checks)) console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
  await ack(host, "host:end", {});
  [host, ...players.map((p) => p.s)].forEach((s) => s.disconnect());
  process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
