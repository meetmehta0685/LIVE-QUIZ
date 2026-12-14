export type Status = "lobby" | "question" | "reveal" | "ended";
export interface LiveState { status: Status; qIndex: number; revealAt: number; endsAt: number }
export interface PublicQuestion { index: number; total: number; text: string; options: string[] }
export interface Question { text: string; options: string[]; correctIndex: number; explanation?: string; source?: string }
/** Every question gets the same answer window (matches the server). */
export const QUESTION_TIME_SEC = 10;
export interface LeaderEntry { playerId: string; name: string; score: number; rank: number }
export interface RevealPayload {
  qIndex: number;
  correctIndex: number;
  explanation?: string;
  source?: string;
  counts: number[];
  answered: number;
  leaderboard: LeaderEntry[];
  isLast: boolean;
}
export type SubmitResult = "ok" | "duplicate" | "late" | "early" | "closed";
