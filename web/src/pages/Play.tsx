import { useCallback, useEffect, useState } from "react";
import { navigate } from "../App";
import { Button, Card, ConnectionBanner, LETTERS, Leaderboard, OPTION_STYLES, TimerBar } from "../components/ui";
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
      <button onClick={() => navigate("/")} className="self-start text-sm text-zinc-400 hover:text-white">← Home</button>
      <h1 className="text-4xl font-black">Join the quiz</h1>
      <Card>
        <form onSubmit={join} className="flex flex-col gap-3">
          <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={6} placeholder="GAME CODE" className="rounded-xl border border-line bg-ink px-4 py-3 text-center font-mono text-2xl tracking-[0.4em] outline-none focus:border-brand" />
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={24} placeholder="Your name" autoFocus={!!code} className="rounded-xl border border-line bg-ink px-4 py-3 text-lg outline-none focus:border-brand" />
          {error && <p className="text-sm text-rose-400">{error}</p>}
          <Button type="submit" disabled={busy || code.length < 6 || !name.trim()} className="py-3 text-lg">{busy ? "Joining…" : "Let's play"}</Button>
        </form>
      </Card>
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
        <div className="space-y-4"><p className="text-zinc-300">{fatal}</p><Button onClick={onLeave}>Join again</Button></div>
      </main>
    );
  }
  if (!view) return <main className="grid min-h-full place-items-center text-zinc-400">Connecting…</main>;

  const { state, question, myAnswer, reveal, me, quiz } = view;
  const chosen = myAnswer?.choice ?? pending;
  const open = state.status === "question" && now >= state.revealAt && now < state.endsAt;

  return (
    <main className="mx-auto flex min-h-full max-w-2xl flex-col gap-5 px-4 py-6">
      <ConnectionBanner connected={connected} message="Connection lost. Reconnecting… your score is safe." />
      <header className="flex items-center justify-between">
        <div>
          <p className="text-xs uppercase tracking-widest text-zinc-500">{quiz.title}</p>
          <p className="font-semibold">{me.name}</p>
        </div>
        <div className="text-right">
          <p className="font-mono text-2xl font-black tabular-nums">{me.score.toLocaleString()}</p>
          <p className="text-xs text-zinc-500">{me.rank ? `Rank #${me.rank}` : "Unranked"}</p>
        </div>
      </header>

      {state.status === "lobby" && (
        <Card className="flex flex-1 flex-col items-center justify-center gap-3 py-16 text-center">
          <div className="h-3 w-3 animate-ping rounded-full bg-brand-2" />
          <h2 className="text-2xl font-bold">You're in!</h2>
          <p className="text-zinc-400">Waiting for the host to start. Keep this screen open.</p>
        </Card>
      )}

      {(state.status === "question" || state.status === "reveal") && question && (
        <section className="flex flex-1 flex-col gap-4">
          <p className="text-sm text-zinc-400">Question {question.index + 1} of {question.total}</p>
          {state.status === "question" && now < state.revealAt ? (
            <Card className="flex flex-1 flex-col items-center justify-center gap-2 py-20 text-center">
              <p className="text-zinc-400">Get ready…</p>
              <p className="text-7xl font-black tabular-nums">{Math.max(1, Math.ceil((state.revealAt - now) / 1000))}</p>
            </Card>
          ) : (
            <>
              <h2 className="animate-pop text-2xl font-bold leading-snug sm:text-3xl">{question.text}</h2>
              {state.status === "question" && <TimerBar now={now} revealAt={state.revealAt} endsAt={state.endsAt} />}
              <div className="grid gap-3">
                {question.options.map((o, i) => {
                  const isChosen = chosen === i;
                  const isCorrect = reveal?.correctIndex === i;
                  let cls = OPTION_STYLES[i];
                  if (reveal) cls = isCorrect ? "bg-emerald-500 ring-4 ring-emerald-300/40" : isChosen ? "bg-rose-600/80" : "bg-white/5 opacity-50";
                  else if (chosen !== null) cls = isChosen ? `${OPTION_STYLES[i]} ring-4 ring-white/70` : "bg-white/5 opacity-40";
                  return (
                    <button
                      key={i}
                      onClick={() => answer(i)}
                      disabled={!open || chosen !== null}
                      className={`animate-pop flex min-h-16 items-center gap-4 rounded-2xl px-5 py-4 text-left text-lg font-semibold text-white transition active:scale-[0.98] disabled:cursor-default ${cls}`}
                      style={{ animationDelay: `${i * 40}ms` }}
                    >
                      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-black/25 font-black">{LETTERS[i]}</span>
                      <span className="flex-1">{o}</span>
                      {reveal && <span className="font-mono text-sm opacity-80">{reveal.counts[i] ?? 0}</span>}
                    </button>
                  );
                })}
              </div>
              {state.status === "question" && chosen !== null && !feedback && (
                <p className="text-center text-zinc-400">{myAnswer ? "Answer locked in. Waiting for the buzzer…" : "Sending…"}</p>
              )}
              {state.status === "question" && chosen === null && now >= state.endsAt && <p className="text-center text-zinc-400">Time's up!</p>}
              {feedback && <p className={`text-center ${feedback.kind === "error" ? "text-rose-400" : "text-amber-300"}`}>{feedback.text}</p>}
              {reveal && <RevealResult reveal={reveal} myAnswer={myAnswer} />}
            </>
          )}
        </section>
      )}

      {state.status === "ended" && (
        <Card className="py-10 text-center">
          <p className="text-sm uppercase tracking-widest text-zinc-400">Final result</p>
          <p className="mt-2 text-5xl font-black">#{me.rank || "–"}</p>
          <p className="mt-1 text-zinc-300">{me.score.toLocaleString()} points</p>
        </Card>
      )}

      {(state.status === "reveal" || state.status === "ended") && (
        <Leaderboard entries={view.leaderboard} highlight={me.playerId} title={state.status === "ended" ? "Final standings" : "Top 10"} />
      )}

      <button onClick={onLeave} className="mt-auto self-center text-xs text-zinc-600 hover:text-zinc-400">Leave game</button>
    </main>
  );
}

function RevealResult({ reveal, myAnswer }: { reveal: RevealPayload; myAnswer: PlayerView["myAnswer"] }) {
  const correct = myAnswer?.choice === reveal.correctIndex;
  return (
    <Card className={`animate-pop text-center ${!myAnswer ? "" : correct ? "border-emerald-500/50" : "border-rose-500/50"}`}>
      <p className="text-2xl font-black">{!myAnswer ? "No answer" : correct ? "Correct!" : "Not quite"}</p>
      {myAnswer?.points != null && myAnswer.points > 0 && <p className="mt-1 text-lg text-emerald-300">+{myAnswer.points} points</p>}
      {reveal.explanation && <p className="mt-2 text-sm text-zinc-400">{reveal.explanation}</p>}
      {reveal.source && <p className="mt-2 text-xs italic text-zinc-500">From the material: “{reveal.source}”</p>}
    </Card>
  );
}
