import { io } from "socket.io-client";
import { SERVER_URL } from "./api";

/** One socket per tab. Socket.IO reconnects on its own with backoff; pages re-identify on "connect". */
export const socket = io(SERVER_URL || undefined, { autoConnect: false, transports: ["websocket"] });

type AckResponse<T> = { ok: true; data: T } | { ok: false; error: string; message: string };

export async function call<T = unknown>(event: string, payload?: unknown): Promise<T> {
  const res: AckResponse<T> = await socket.timeout(6000).emitWithAck(event, payload ?? {});
  if (!res.ok) throw Object.assign(new Error(res.message), { code: res.error });
  return res.data;
}

/**
 * Clock sync (NTP-style): estimate serverTime - localTime from the lowest-latency of a few
 * round trips. Every client then shows the question at the same server instant (revealAt),
 * regardless of when the message arrived or how wrong the phone's clock is.
 */
let offset = 0;
export const serverNow = () => Date.now() + offset;

export async function syncClock(samples = 5) {
  let best = { rtt: Infinity, offset: 0 };
  for (let i = 0; i < samples; i++) {
    const sent = Date.now();
    const server: number = await socket.timeout(3000).emitWithAck("time:sync", {}).catch(() => NaN);
    const received = Date.now();
    if (Number.isNaN(server)) continue;
    const rtt = received - sent;
    if (rtt < best.rtt) best = { rtt, offset: server + rtt / 2 - received };
  }
  if (best.rtt !== Infinity) offset = best.offset;
}
