import { useCallback, useEffect, useState } from "react";
import { navigate } from "../App";
import { BackLink, Button, Card, Check, ConnectionBanner, Cross, FIELD, LETTERS, Leaderboard, OPTION_STYLES, TimerBar } from "../components/ui";
import { api } from "../lib/api";
import { useConnected, useLocalStorage, useServerNow } from "../lib/hooks";
import { call, serverNow, socket, syncClock } from "../lib/socket";
import type { LeaderEntry, LiveState, PublicQuestion, RevealPayload, SubmitResult } from "../lib/types";

interface Session { quizId: string; token: string; name: string; code: string }

interface PlayerView {
  quiz: { id: string; title: string; code: string; total: number };
  me: { playerId: string; name: string; score: number; rank: number };
  state: LiveState;
  question: PublicQuestion | null;
  myAnswer: { choice: number; points: number | null } | null;
  reveal: RevealPayload | null;
  leaderboard: LeaderEntry[];
}

export default function Play() {
  const urlCode = new URLSearchParams(location.search).get("code")?.toUpperCase() ?? "";
  const [session, setSession] = useLocalStorage<Session | null>("quiz:player", null);
  const active = session && (!urlCode || urlCode === session.code) ? session : null;
  return active ? <Game session={active} onLeave={() => setSession(null)} /> : <JoinForm initialCode={urlCode} onJoined={setSession} />;
}

function JoinForm({ initialCode, onJoined }: { initialCode: string; onJoined: (s: Session) => void }) {
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function join(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ quizId: string; token: string; name: string }>(`/api/quizzes/${encodeURIComponent(code)}/join`, { name });
      history.replaceState(null, "", `/play?code=${code}`);
      onJoined({ quizId: res.quizId, token: res.token, name: res.name, code });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-full max-w-md flex-col justify-center gap-6 px-5 py-10">
      <BackLink onClick={() => navigate("/")} />
      <h1 className="font-display text-6xl font-extrabold uppercase leading-[0.9]">Join the quiz</h1>
      <form onSubmit={join} className="flex flex-col gap-3">
        <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={6} placeholder="GAME CODE" aria-label="Game code" autoComplete="off" className={`${FIELD} py-3 text-center font-display text-4xl font-extrabold tracking-[0.3em]`} />
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="Your name" aria-label="Your name" autoFocus={!!code} className={`${FIELD} py-3 text-lg`} />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <Button type="submit" disabled={busy || code.length < 6 || !name.trim()} className="py-3 text-lg">{busy ? "Joining…" : "Let’s play"}</Button>
      </form>
    </main>
  );
}

type Feedback = { kind: "info" | "error"; text: string } | null;

function Game({ session, onLeave }: { session: Session; onLeave: () => void }) {
  const [view, setView] = useState<PlayerView | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const connected = useConnected();
  const status = view?.state.status;
  const now = useServerNow(status === "question");

  // (Re)identify on every connect: this is the whole reconnect story. The server holds the
  // truth (score, open question, my locked answer); the client just asks for a fresh snapshot.
  const resume = useCallback(async () => {
    try {
      await syncClock();
      const v = await call<PlayerView>("player:resume", { quizId: session.quizId, token: session.token });
      setView(v);
      setPending(null);
      setFatal(null);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "forbidden" || code === "not_found") setFatal("This game session is no longer valid.");
    }
  }, [session]);

  useEffect(() => {
    socket.on("connect", resume);
    socket.on("question", (e: { state: LiveState; question: PublicQuestion }) => {
      setView((v) => v && { ...v, state: e.state, question: e.question, myAnswer: null, reveal: null });
      setPending(null);
      setFeedback(null);
    });
    socket.on("reveal", (r: RevealPayload) =>
      setView((v) => v && { ...v, state: { ...v.state, status: "reveal" }, reveal: r, leaderboard: r.leaderboard }),
    );
    socket.on("me", (r: { qIndex: number; choice: number | null; points: number; score: number; rank: number }) =>
      setView((v) => {
        if (!v) return v;
        const myAnswer = r.qIndex === v.state.qIndex && r.choice !== null ? { choice: r.choice, points: r.points } : v.myAnswer;
        return { ...v, me: { ...v.me, score: r.score, rank: r.rank }, myAnswer };
      }),
    );
    socket.on("ended", (e: { leaderboard: LeaderEntry[] }) =>
      setView((v) => v && { ...v, state: { ...v.state, status: "ended" }, leaderboard: e.leaderboard }),
    );
    if (socket.connected) resume();
    else socket.connect();
    return () => {
      socket.off("connect", resume);
      socket.off("question").off("reveal").off("me").off("ended");
    };
  }, [resume]);

  async function answer(choice: number) {
    if (!view || view.myAnswer || pending !== null) return;
    const { qIndex, endsAt } = view.state;
    setPending(choice);
    setFeedback(null);
    // Retrying is safe: the server keeps only the first answer per player per question,
    // so a resend after a timeout can never count twice.
    while (serverNow() < endsAt + 1000) {
      try {
        const { result } = await call<{ result: SubmitResult }>("answer:submit", { qIndex, choice });
        if (result === "ok" || result === "duplicate") {
          setView((v) => v && v.state.qIndex === qIndex ? { ...v, myAnswer: v.myAnswer ?? { choice, points: null } } : v);
        } else if (result === "early") {
          await new Promise((r) => setTimeout(r, 150));
          continue;
        } else {
          setFeedback({ kind: "error", text: result === "late" ? "Too late! Time was up." : "This question is closed." });
          setPending(null);
        }
        return;
      } catch {
        setFeedback({ kind: "info", text: "Weak connection, retrying…" });
        await new Promise((r) => setTimeout(r, 400));
      }
    }
    setPending(null);
    setFeedback({ kind: "error", text: "Couldn't reach the server in time." });
  }

  if (fatal) {
    return (
      <main className="grid min-h-full place-items-center p-6 text-center">
        <div className="space-y-4"><p className="text-muted">{fatal}</p><Button onClick={onLeave}>Join again</Button></div>
      </main>
    );
  }
  if (!view) return <main className="grid min-h-full place-items-center text-muted">Connecting…</main>;

  const { state, question, myAnswer, reveal, me, quiz } = view;
  const chosen = myAnswer?.choice ?? pending;
  const open = state.status === "question" && now >= state.revealAt && now < state.endsAt;

  return (
    <main className="mx-auto flex min-h-full max-w-2xl flex-col gap-5 px-4 py-6">
      <ConnectionBanner connected={connected} message="Connection lost. Reconnecting… your score is safe." />
      <header className="flex items-center justify-between">
        <div>
          <p className="text-sm text-muted">{quiz.title}</p>
          <p className="font-semibold">{me.name}</p>
        </div>
        <div className="text-right">
          <p className="font-display text-4xl font-extrabold leading-none tabular-nums">{me.score.toLocaleString()}</p>
          <p className="mt-1 text-sm text-muted">{me.rank ? `Rank #${me.rank}` : "Unranked"}</p>
        </div>
      </header>

      {state.status === "lobby" && (
        <Card className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
          <h2 className="font-display text-5xl font-extrabold uppercase">You’re in!</h2>
          <p className="flex items-center gap-2 text-muted">
            <span className="h-2 w-2 animate-pulse rounded-full bg-ok" aria-hidden="true" />
            Waiting for the host to start. Keep this screen open.
          </p>
        </Card>
      )}

      {(state.status === "question" || state.status === "reveal") && question && (
        <section className="flex flex-1 flex-col gap-4">
          <p className="text-sm text-muted">Question {question.index + 1} of {question.total}</p>
          {state.status === "question" && now < state.revealAt ? (
            <Card className="flex flex-1 flex-col items-center justify-center gap-2 py-20 text-center">
              <p className="text-muted">Get ready…</p>
              <p className="font-display text-9xl font-extrabold leading-none tabular-nums">{Math.max(1, Math.ceil((state.revealAt - now) / 1000))}</p>
            </Card>
          ) : (
            <>
              <h2 className="animate-rise text-2xl font-semibold leading-snug sm:text-3xl">{question.text}</h2>
              {state.status === "question" && <TimerBar now={now} revealAt={state.revealAt} endsAt={state.endsAt} />}
              <div className="grid gap-3">
                {question.options.map((o, i) => {
                  const isChosen = chosen === i;
                  const isCorrect = reveal?.correctIndex === i;
                  const live = `${OPTION_STYLES[i]} text-white`;
                  const picked = `${live} ring-2 ring-chalk ring-offset-2 ring-offset-ink`;
                  let cls = live;
                  if (reveal) cls = isCorrect ? picked : isChosen ? "bg-raised text-muted ring-1 ring-bad/60" : "bg-raised text-faint";
                  else if (chosen !== null) cls = isChosen ? picked : "bg-raised text-faint";
                  return (
                    <button
                      key={i}
                      onClick={() => answer(i)}
                      disabled={!open || chosen !== null}
                      className={`animate-rise flex min-h-16 items-center gap-4 rounded-2xl px-5 py-4 text-left text-lg font-semibold transition-[filter,transform] duration-150 active:enabled:scale-[0.98] disabled:cursor-default ${cls}`}
                      style={{ animationDelay: `${60 + i * 50}ms` }}
                    >
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-black/25 font-display text-xl font-extrabold">{LETTERS[i]}</span>
                      <span className="flex-1">{o}</span>
                      {reveal && isCorrect && <Check className="text-2xl" />}
                      {reveal && isChosen && !isCorrect && <Cross className="text-xl text-bad" />}
                      {reveal && <span className="w-6 text-right font-display text-xl font-bold tabular-nums opacity-80" title="Players who chose this">{reveal.counts[i] ?? 0}</span>}
                    </button>
                  );
                })}
              </div>
              {state.status === "question" && chosen !== null && !feedback && (
                <p className="text-center text-muted">{myAnswer ? "Answer locked in. Waiting for the buzzer…" : "Sending…"}</p>
              )}
              {state.status === "question" && chosen === null && now >= state.endsAt && <p className="text-center text-muted">Time’s up!</p>}
              {feedback && <p className={`text-center ${feedback.kind === "error" ? "text-bad" : "text-warn"}`}>{feedback.text}</p>}
              {reveal && <RevealResult reveal={reveal} myAnswer={myAnswer} />}
            </>
          )}
        </section>
      )}

      {state.status === "ended" && (
        <Card className="py-10 text-center">
          <p className="text-muted">Final result</p>
          <p className="mt-2 font-display text-8xl font-extrabold leading-none tabular-nums">#{me.rank || "–"}</p>
          <p className="mt-2 text-lg">{me.score.toLocaleString()} points</p>
        </Card>
      )}

      {(state.status === "reveal" || state.status === "ended") && (
        <Leaderboard entries={view.leaderboard} highlight={me.playerId} title={state.status === "ended" ? "Final standings" : "Top 10"} />
      )}

      <button onClick={onLeave} className="mt-auto self-center rounded-md px-2 py-1 text-sm text-faint transition-colors hover:text-chalk">Leave game</button>
    </main>
  );
}

function RevealResult({ reveal, myAnswer }: { reveal: RevealPayload; myAnswer: PlayerView["myAnswer"] }) {
  const correct = myAnswer?.choice === reveal.correctIndex;
  return (
    <Card className={`animate-rise text-center ${!myAnswer ? "" : correct ? "border-ok/60" : "border-bad/60"}`}>
      <p className={`font-display text-4xl font-extrabold uppercase ${!myAnswer ? "" : correct ? "text-ok" : "text-bad"}`}>{!myAnswer ? "No answer" : correct ? "Correct!" : "Not quite"}</p>
      {myAnswer?.points != null && myAnswer.points > 0 && <p className="mt-1 font-display text-2xl font-bold tabular-nums text-ok">+{myAnswer.points} points</p>}
      {reveal.explanation && <p className="mx-auto mt-3 max-w-prose text-muted">{reveal.explanation}</p>}
      {reveal.source && <p className="mx-auto mt-3 max-w-prose text-sm italic text-faint">From the material: “{reveal.source}”</p>}
    </Card>
  );
}
