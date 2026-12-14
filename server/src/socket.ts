import type { Server, Socket } from "socket.io";
import { QuizError, type Broadcaster, type QuizEngine } from "./engine/QuizEngine.js";
import type { LeaderEntry, LiveState, PublicQuestion, RevealPayload } from "./types.js";

type Ack = (res: { ok: true; data?: unknown } | { ok: false; error: string; message: string }) => void;

const room = (quizId: string) => `quiz:${quizId}`;
const hostRoom = (quizId: string) => `host:${quizId}`;
const HOST_STATS_INTERVAL_MS = 250;

/**
 * Real-time gateway. Clients talk to it with request/ack events; the engine pushes
 * through the Broadcaster methods. Stateless: identity is re-established from a token
 * on every (re)connect, so a dropped phone can come back on any instance.
 */
export class SocketGateway implements Broadcaster {
  private engine!: QuizEngine;
  private statsTimers = new Map<string, NodeJS.Timeout>();

  constructor(private io: Server) {}

  attach(engine: QuizEngine) {
    this.engine = engine;
    this.io.on("connection", (socket) => this.onConnection(socket));
  }

  private onConnection(socket: Socket) {
    const handle =
      <T>(fn: (payload: T) => Promise<unknown>) =>
      async (payload: T, ack?: Ack) => {
        try {
          const data = await fn(payload ?? ({} as T));
          ack?.({ ok: true, data });
        } catch (err) {
          if (err instanceof QuizError) ack?.({ ok: false, error: err.code, message: err.message });
          else {
            console.error("[socket]", err);
            ack?.({ ok: false, error: "internal", message: "Something went wrong" });
          }
        }
      };

    // Clock sync: client measures RTT and offset against the server clock.
    socket.on("time:sync", (_: unknown, ack?: (t: number) => void) => ack?.(Date.now()));

    socket.on(
      "player:resume",
      handle(async ({ quizId, token }: { quizId: string; token: string }) => {
        const player = await this.engine.authPlayer(quizId, token);
        socket.data = { role: "player", quizId, playerId: player.id };
        await socket.join(room(quizId));
        this.scheduleHostStats(quizId);
        return this.engine.playerView(quizId, player);
      }),
    );

    socket.on(
      "answer:submit",
      handle(async ({ qIndex, choice }: { qIndex: number; choice: number }) => {
        const { role, quizId, playerId } = socket.data ?? {};
        if (role !== "player") throw new QuizError("forbidden", "Join the quiz first");
        // Ack says only whether it was accepted, never whether it was correct (no leaking answers).
        return { result: await this.engine.submit(quizId, playerId, qIndex, choice) };
      }),
    );

    socket.on(
      "host:attach",
      handle(async ({ quizId, hostToken }: { quizId: string; hostToken: string }) => {
        const view = await this.engine.hostView(quizId, hostToken);
        socket.data = { role: "host", quizId, hostToken };
        await socket.join([room(quizId), hostRoom(quizId)]);
        return view;
      }),
    );

    socket.on(
      "host:next",
      handle(async () => {
        const { role, quizId, hostToken } = socket.data ?? {};
        if (role !== "host") throw new QuizError("forbidden", "Not a host connection");
        return this.engine.advance(quizId, hostToken);
      }),
    );

    socket.on(
      "host:end",
      handle(async () => {
        const { role, quizId, hostToken } = socket.data ?? {};
        if (role !== "host") throw new QuizError("forbidden", "Not a host connection");
        await this.engine.end(quizId, hostToken);
      }),
    );

    socket.on("disconnect", () => {
      if (socket.data?.role === "player") this.scheduleHostStats(socket.data.quizId);
    });
  }

  // ---------- Broadcaster ----------

  question(quizId: string, e: { state: LiveState; question: PublicQuestion; serverNow: number }) {
    this.io.to(room(quizId)).emit("question", e);
  }

  reveal(quizId: string, e: RevealPayload) {
    this.io.to(room(quizId)).emit("reveal", e);
    void this.pushPersonalResults(quizId, e.qIndex);
  }

  ended(quizId: string, e: { leaderboard: LeaderEntry[] }) {
    this.io.to(room(quizId)).emit("ended", e);
    void this.pushPersonalResults(quizId, null);
  }

  answerReceived(quizId: string) {
    this.scheduleHostStats(quizId);
  }

  playerJoined(quizId: string) {
    this.scheduleHostStats(quizId);
  }

  // ---------- helpers ----------

  /** Each player gets their own points, total and rank after a question closes. */
  private async pushPersonalResults(quizId: string, qIndex: number | null) {
    try {
      const sockets = await this.io.in(room(quizId)).fetchSockets();
      await Promise.all(
        sockets
          .filter((s) => s.data?.role === "player")
          .map(async (s) => {
            const r = await this.engine.playerResult(quizId, s.data.playerId, qIndex ?? -1);
            s.emit("me", r);
          }),
      );
    } catch (err) {
      console.error("[socket] personal results", err);
    }
  }

  /** Host sees live join/answer counts, batched to at most 4 updates a second. */
  private scheduleHostStats(quizId: string) {
    if (this.statsTimers.has(quizId)) return;
    this.statsTimers.set(
      quizId,
      setTimeout(async () => {
        this.statsTimers.delete(quizId);
        try {
          const stats = await this.engine.liveStats(quizId);
          const online = (await this.io.in(room(quizId)).fetchSockets()).filter((s) => s.data?.role === "player").length;
          this.io.to(hostRoom(quizId)).emit("stats", { ...stats, online });
        } catch (err) {
          console.error("[socket] stats", err);
        }
      }, HOST_STATS_INTERVAL_MS),
    );
  }
}
