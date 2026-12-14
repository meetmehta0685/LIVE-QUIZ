import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LeaderEntry } from "../lib/types";

export const OPTION_STYLES = [
  "bg-rose-500/90 hover:bg-rose-500",
  "bg-sky-500/90 hover:bg-sky-500",
  "bg-amber-500/90 hover:bg-amber-500",
  "bg-emerald-500/90 hover:bg-emerald-500",
];
export const LETTERS = ["A", "B", "C", "D"];

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" }) {
  const styles = {
    primary: "bg-brand hover:bg-brand/85 text-white shadow-lg shadow-brand/25",
    ghost: "bg-white/5 hover:bg-white/10 text-zinc-200 border border-line",
    danger: "bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30",
  }[variant];
  return (
    <button
      {...props}
      className={`rounded-xl px-4 py-2.5 font-semibold transition disabled:opacity-40 disabled:cursor-not-allowed ${styles} ${className}`}
    />
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-line bg-panel/80 backdrop-blur p-5 ${className}`}>{children}</div>;
}

export function TimerBar({ now, revealAt, endsAt }: { now: number; revealAt: number; endsAt: number }) {
  const total = endsAt - revealAt;
  const left = Math.max(0, endsAt - now);
  const pct = Math.min(100, (left / total) * 100);
  const secs = Math.ceil(left / 1000);
  return (
    <div className="flex items-center gap-3">
      <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-white/10">
        <div
          className={`h-full rounded-full transition-[width] duration-100 ease-linear ${secs <= 3 ? "bg-rose-500" : "bg-gradient-to-r from-brand to-brand-2"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className={`w-8 text-right font-mono text-xl font-bold tabular-nums ${secs <= 3 ? "text-rose-400" : ""}`}>{secs}</span>
    </div>
  );
}

export function Leaderboard({ entries, highlight, title = "Leaderboard" }: { entries: LeaderEntry[]; highlight?: string; title?: string }) {
  return (
    <Card>
      <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-zinc-400">{title}</h3>
      {entries.length === 0 ? (
        <p className="text-zinc-500">No scores yet.</p>
      ) : (
        <ol className="space-y-1.5">
          {entries.map((e) => (
            <li
              key={e.playerId}
              className={`flex items-center gap-3 rounded-lg px-3 py-2 ${e.playerId === highlight ? "bg-brand/20 ring-1 ring-brand/50" : "bg-white/[0.03]"}`}
            >
              <span className={`w-6 text-center font-bold ${e.rank <= 3 ? "text-amber-300" : "text-zinc-500"}`}>{e.rank}</span>
              <span className="flex-1 truncate">{e.name}</span>
              <span className="font-mono tabular-nums text-zinc-300">{e.score.toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

export function ConnectionBanner({ connected, message }: { connected: boolean; message: string }) {
  if (connected) return null;
  return (
    <div className="fixed inset-x-0 top-0 z-50 bg-amber-500 px-4 py-2 text-center text-sm font-semibold text-black">{message}</div>
  );
}
