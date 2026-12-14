export type Status = "lobby" | "question" | "reveal" | "ended";
export interface LiveState { status: Status; qIndex: number; revealAt: number; endsAt: number }
export interface PublicQuestion { index: number; total: number; text: string; options: string[] }
export interface Question { text: string; options: string[]; correctIndex: number; explanation?: string; timeLimitSec?: number; source?: string }
export const TIME_LIMITS = [5, 10, 15, 20, 25, 30];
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
