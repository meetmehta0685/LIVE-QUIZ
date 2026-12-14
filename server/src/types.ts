export interface Question {
  text: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
  /** Answer window for this question: 5-30 s in 5 s steps. Defaults to 10 s. */
  timeLimitSec?: number;
  /** For questions drafted from uploaded material: the sentence that supports the answer. */
  source?: string;
}

export const TIME_LIMITS_SEC = [5, 10, 15, 20, 25, 30] as const;
export const DEFAULT_TIME_LIMIT_SEC = 10;

/** What players see while a question is open: never includes the answer. */
export interface PublicQuestion {
  index: number;
  total: number;
  text: string;
  options: string[];
}

export type Status = "lobby" | "question" | "reveal" | "ended";

/**
 * Authoritative live state of one quiz. All times are server epoch ms.
 * revealAt: the moment every client shows the question (sent ahead of time so slow
 * networks receive it before then). endsAt: the visible deadline (revealAt + 10s).
 */
export interface LiveState {
  status: Status;
  qIndex: number; // -1 in lobby
  revealAt: number;
  endsAt: number;
}

export interface QuizMeta {
  id: string;
  code: string;
  title: string;
  hostToken: string;
  questions: Question[];
  createdAt: number;
}

export interface Player {
  id: string;
  name: string;
  token: string;
}

export interface AnswerRecord {
  choice: number;
  receivedAt: number;
  points: number;
  correct: boolean;
}

export type SubmitResult = "ok" | "duplicate" | "late" | "early" | "closed";

export interface LeaderEntry {
  playerId: string;
  name: string;
  score: number;
  rank: number;
}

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
