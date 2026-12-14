import type { ButtonHTMLAttributes, ReactNode, SVGProps } from "react";
import type { LeaderEntry } from "../lib/types";

/** Answer colours: the only hues in the interface, shared by the host screen and the phones. */
export const OPTION_STYLES = [
  "bg-opt-a hover:enabled:brightness-110",
  "bg-opt-b hover:enabled:brightness-110",
  "bg-opt-c hover:enabled:brightness-110",
  "bg-opt-d hover:enabled:brightness-110",
];
export const LETTERS = ["A", "B", "C", "D"];

/** Shared text-field look. */
export const FIELD = "rounded-xl border border-line bg-ink px-4 py-2.5 outline-none transition-colors focus:border-chalk/70";

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "ghost" | "danger" }) {
  const styles = {
    primary: "bg-chalk text-ink hover:enabled:bg-white",
    ghost: "border border-line text-chalk hover:enabled:border-faint hover:enabled:bg-raised",
    danger: "border border-bad/40 text-bad hover:enabled:bg-bad/10",
  }[variant];
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${styles} ${className}`}
    />
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-line bg-panel p-5 ${className}`}>{children}</div>;
}

export function TimerBar({ now, revealAt, endsAt }: { now: number; revealAt: number; endsAt: number }) {
  const total = endsAt - revealAt;
  const left = Math.max(0, endsAt - now);
  const pct = Math.min(100, (left / total) * 100);
  const secs = Math.ceil(left / 1000);
  const urgent = secs <= 3;
  return (
    <div className="flex items-center gap-4">
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-line">
        <div
          className={`h-full rounded-full transition-[width,background-color] duration-100 ease-linear ${urgent ? "bg-bad" : "bg-chalk"}`}
          style={{ width: `${pct}%` }}
        />
      </div>
      <span className={`w-10 text-right font-display text-3xl font-extrabold tabular-nums leading-none ${urgent ? "text-bad" : ""}`}>{secs}</span>
    </div>
  );
}

export function Leaderboard({ entries, highlight, title = "Leaderboard" }: { entries: LeaderEntry[]; highlight?: string; title?: string }) {
  return (
    <Card>
      <h3 className="mb-3 font-semibold text-muted">{title}</h3>
      {entries.length === 0 ? (
        <p className="text-faint">No scores yet.</p>
      ) : (
        <ol className="space-y-1">
          {entries.map((e) => (
            <li
              key={e.playerId}
              className={`flex items-center gap-3 rounded-lg px-3 py-2 ${e.playerId === highlight ? "bg-chalk text-ink" : "bg-raised"}`}
            >
              <span className={`w-6 text-center font-display text-lg font-extrabold tabular-nums ${e.playerId === highlight ? "" : e.rank <= 3 ? "text-chalk" : "text-faint"}`}>{e.rank}</span>
              <span className="flex-1 truncate">{e.name}</span>
              <span className="font-display text-lg font-bold tabular-nums">{e.score.toLocaleString()}</span>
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
    <div role="status" className="fixed inset-x-0 top-0 z-50 bg-warn px-4 py-2 text-center text-sm font-semibold text-ink">{message}</div>
  );
}

// ---------------------------------------------------------------- icons

function Svg({ children, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...props}>
      {children}
    </svg>
  );
}

export const ArrowLeft = (p: SVGProps<SVGSVGElement>) => <Svg {...p}><path d="M19 12H5M11 18l-6-6 6-6" /></Svg>;
export const ArrowRight = (p: SVGProps<SVGSVGElement>) => <Svg {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Svg>;
export const Check = (p: SVGProps<SVGSVGElement>) => <Svg {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></Svg>;
export const Cross = (p: SVGProps<SVGSVGElement>) => <Svg {...p}><path d="M6 6l12 12M18 6L6 18" /></Svg>;
export const Plus = (p: SVGProps<SVGSVGElement>) => <Svg {...p}><path d="M12 5v14M5 12h14" /></Svg>;

export function BackLink({ onClick, children = "Home" }: { onClick: () => void; children?: ReactNode }) {
  return (
    <button onClick={onClick} className="inline-flex items-center gap-1.5 self-start rounded-md text-sm text-muted transition-colors hover:text-chalk">
      <ArrowLeft /> {children}
    </button>
  );
}
