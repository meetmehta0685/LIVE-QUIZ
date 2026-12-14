/**
 * Correct answers earn 500 base points + up to 500 speed bonus, decaying linearly over the
 * answer window. Speed is measured on the server clock from revealAt, the same instant for
 * everyone, so network latency to the server is the only unfairness left (bounded by graceMs).
 */
export function scoreAnswer(correct: boolean, receivedAt: number, revealAt: number, questionMs: number): number {
  if (!correct) return 0;
  const elapsed = Math.min(Math.max(receivedAt - revealAt, 0), questionMs);
  return Math.round(500 + 500 * (1 - elapsed / questionMs));
}
