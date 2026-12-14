import { QRCodeSVG } from "qrcode.react";
import { useCallback, useEffect, useState } from "react";
import { navigate } from "../App";
import { Button, Card, ConnectionBanner, LETTERS, Leaderboard, OPTION_STYLES, TimerBar } from "../components/ui";
import { api, upload } from "../lib/api";
import { useConnected, useLocalStorage, useServerNow } from "../lib/hooks";
import { call, socket, syncClock } from "../lib/socket";
import { TIME_LIMITS, type LeaderEntry, type LiveState, type Question, type RevealPayload } from "../lib/types";

interface HostCreds { quizId: string; hostToken: string; code: string }

export default function Host() {
  const [creds, setCreds] = useLocalStorage<HostCreds | null>("quiz:host", null);
  return creds ? <HostConsole creds={creds} onReset={() => setCreds(null)} /> : <QuizBuilder onCreated={setCreds} />;
}

// ---------------------------------------------------------------- builder

const blank = (timeLimitSec = 10): Question => ({ text: "", options: ["", "", "", ""], correctIndex: 0, explanation: "", timeLimitSec });

type DraftResponse = { questions: Question[]; source: "ai" | "bank"; models?: string[]; warning?: string; material?: { words: number; sampled: boolean } };

function QuizBuilder({ onCreated }: { onCreated: (c: HostCreds) => void }) {
  const [title, setTitle] = useState("Friday Night Quiz");
  const [mode, setMode] = useState<"topic" | "material">("topic");
  const [topic, setTopic] = useState("");
  const [focus, setFocus] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [pasted, setPasted] = useState("");
  const [count, setCount] = useState(5);
  const [difficulty, setDifficulty] = useState<"easy" | "medium" | "hard">("medium");
  const [defaultTime, setDefaultTime] = useState(10);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [busy, setBusy] = useState<"gen" | "create" | null>(null);
  const [note, setNote] = useState<{ kind: "ai" | "warn" | "error"; text: string } | null>(null);

  async function generate() {
    setBusy("gen");
    setNote(null);
    try {
      let res: DraftResponse;
      if (mode === "topic") {
        res = await api<DraftResponse>("/api/ai/questions", { topic: topic.trim() || "general knowledge", count, difficulty });
      } else {
        const form = new FormData();
        if (file) form.append("file", file);
        else form.append("text", pasted);
        form.append("focus", focus);
        form.append("count", String(count));
        form.append("difficulty", difficulty);
        res = await upload<DraftResponse>("/api/ai/questions/from-material", form);
      }
      // New drafts are appended, so a host can mix topic questions with chapter questions.
      setQuestions((qs) => [...qs, ...res.questions.map((q) => ({ ...q, explanation: q.explanation ?? "", timeLimitSec: defaultTime }))]);
      const by = res.models?.length ? ` with ${res.models.join(", ")}` : "";
      const scope = res.material ? ` from ${res.material.words.toLocaleString()} words of material${res.material.sampled ? " (sampled across the whole text)" : ""}` : "";
      if (res.source === "bank") setNote({ kind: "warn", text: res.warning ?? "Loaded questions from the built-in bank." });
      else if (res.questions.length === 0) setNote({ kind: "error", text: res.warning ?? "No questions could be drafted." });
      else setNote({ kind: res.warning ? "warn" : "ai", text: res.warning ?? `Drafted ${res.questions.length} questions${scope}${by}. Review before you go live.` });
    } catch (e) {
      setNote({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  async function create() {
    setBusy("create");
    setNote(null);
    try {
      const clean = questions.map((q) => ({ ...q, explanation: q.explanation?.trim() || undefined }));
      const res = await api<HostCreds & { quizId: string }>("/api/quizzes", { title, questions: clean });
      onCreated({ quizId: res.quizId, hostToken: res.hostToken, code: res.code });
    } catch (e) {
      setNote({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(null);
    }
  }

  const update = (i: number, q: Partial<Question>) => setQuestions((qs) => qs.map((x, j) => (j === i ? { ...x, ...q } : x)));
  const setAllTimes = (sec: number) => {
    setDefaultTime(sec);
    setQuestions((qs) => qs.map((q) => ({ ...q, timeLimitSec: sec })));
  };
  const valid = questions.length > 0 && questions.every((q) => q.text.trim().length >= 5 && q.options.every((o) => o.trim()));
  const canGenerate = busy === null && (mode === "topic" || !!file || pasted.trim().length >= 200);
  const totalSec = questions.reduce((a, q) => a + (q.timeLimitSec ?? 10), 0);

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-5 py-10">
      <div className="flex items-center justify-between">
        <button onClick={() => navigate("/")} className="text-sm text-zinc-400 hover:text-white">← Home</button>
        <span className="text-sm font-semibold uppercase tracking-widest text-brand-2">Host studio</span>
      </div>

      <Card className="space-y-4">
        <label className="block">
          <span className="text-sm text-zinc-400">Quiz title</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} className="mt-1 w-full rounded-xl border border-line bg-ink px-4 py-2.5 text-lg font-semibold outline-none focus:border-brand" />
        </label>

        <div className="rounded-xl border border-brand/30 bg-brand/5 p-4">
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <span className="rounded-md bg-brand/20 px-2 py-0.5 text-xs font-bold uppercase tracking-wider text-brand">AI</span>
            <div className="flex rounded-lg border border-line bg-ink p-0.5 text-sm">
              {(["topic", "material"] as const).map((m) => (
                <button key={m} onClick={() => setMode(m)} className={`rounded-md px-3 py-1.5 font-semibold transition ${mode === m ? "bg-brand text-white" : "text-zinc-400 hover:text-white"}`}>
                  {m === "topic" ? "From a topic" : "From your material"}
                </button>
              ))}
            </div>
          </div>

          {mode === "topic" ? (
            <input
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && canGenerate && generate()}
              placeholder="e.g. Indian cricket, 90s Bollywood, space exploration"
              className="w-full rounded-xl border border-line bg-ink px-4 py-2.5 outline-none focus:border-brand"
            />
          ) : (
            <div className="space-y-3">
              <label className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center transition ${file ? "border-emerald-500/50 bg-emerald-500/5" : "border-line hover:border-brand/60"}`}>
                <input type="file" accept=".pdf,.docx,.txt,.md" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                {file ? (
                  <>
                    <span className="font-semibold">{file.name}</span>
                    <span className="text-xs text-zinc-400">{(file.size / 1024).toFixed(0)} KB · click to change</span>
                  </>
                ) : (
                  <>
                    <span className="font-semibold">Upload a chapter or notes</span>
                    <span className="text-xs text-zinc-400">PDF, DOCX, TXT or Markdown · up to 10 MB</span>
                  </>
                )}
              </label>
              {file && <button onClick={() => setFile(null)} className="text-xs text-zinc-400 hover:text-white">Remove file and paste text instead</button>}
              {!file && (
                <textarea
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  rows={5}
                  placeholder="…or paste the text here (at least a few paragraphs)"
                  className="w-full rounded-xl border border-line bg-ink px-4 py-2.5 text-sm outline-none focus:border-brand"
                />
              )}
              <input
                value={focus}
                onChange={(e) => setFocus(e.target.value)}
                placeholder="Optional focus, e.g. 'only the section on photosynthesis'"
                className="w-full rounded-xl border border-line bg-ink px-4 py-2.5 text-sm outline-none focus:border-brand"
              />
              <p className="text-xs text-zinc-500">
                Questions use only facts from your material, and each one shows the sentence it came from. Questions whose quote can't be found in the material are dropped automatically.
                The text is sent to free third-party AI models, which may log it, so don't upload anything confidential.
              </p>
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-3">
            <select value={count} onChange={(e) => setCount(Number(e.target.value))} className="rounded-xl border border-line bg-ink px-3 py-2.5">
              {[3, 5, 8, 10].map((n) => <option key={n} value={n}>{n} questions</option>)}
            </select>
            <select value={difficulty} onChange={(e) => setDifficulty(e.target.value as typeof difficulty)} className="rounded-xl border border-line bg-ink px-3 py-2.5">
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
            <div className="flex-1" />
            <Button onClick={generate} disabled={!canGenerate}>{busy === "gen" ? "Drafting… (free models can take ~30 s)" : "Generate"}</Button>
          </div>
        </div>
        {note && (
          <p className={`rounded-lg px-3 py-2 text-sm ${note.kind === "ai" ? "bg-emerald-500/10 text-emerald-300" : note.kind === "warn" ? "bg-amber-500/10 text-amber-300" : "bg-rose-500/10 text-rose-300"}`}>
            {note.text}
          </p>
        )}
      </Card>

      {questions.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-sm text-zinc-400">
          <span>{questions.length} questions · about {Math.ceil((totalSec + questions.length * 8) / 60)} min of play</span>
          <label className="flex items-center gap-2">
            Answer time for all questions
            <TimeSelect value={defaultTime} onChange={setAllTimes} />
          </label>
        </div>
      )}

      {questions.map((q, i) => (
        <Card key={i} className="space-y-3 animate-pop">
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm font-semibold text-zinc-400">Question {i + 1}</span>
            <div className="flex items-center gap-3">
              <label className="flex items-center gap-2 text-sm text-zinc-400">
                ⏱ <TimeSelect value={q.timeLimitSec ?? 10} onChange={(sec) => update(i, { timeLimitSec: sec })} />
              </label>
              <button onClick={() => setQuestions((qs) => qs.filter((_, j) => j !== i))} className="text-sm text-rose-400 hover:text-rose-300">Remove</button>
            </div>
          </div>
          <input value={q.text} onChange={(e) => update(i, { text: e.target.value })} placeholder="Question" className="w-full rounded-xl border border-line bg-ink px-4 py-2.5 font-semibold outline-none focus:border-brand" />
          <div className="grid gap-2 sm:grid-cols-2">
            {q.options.map((o, j) => (
              <label key={j} className={`flex items-center gap-2 rounded-xl border px-3 py-2 ${q.correctIndex === j ? "border-emerald-500/60 bg-emerald-500/10" : "border-line bg-ink"}`}>
                <input type="radio" name={`correct-${i}`} checked={q.correctIndex === j} onChange={() => update(i, { correctIndex: j })} className="accent-emerald-500" title="Mark as correct" />
                <span className="w-4 font-bold text-zinc-500">{LETTERS[j]}</span>
                <input value={o} onChange={(e) => update(i, { options: q.options.map((x, k) => (k === j ? e.target.value : x)) })} className="flex-1 bg-transparent outline-none" placeholder={`Option ${LETTERS[j]}`} />
              </label>
            ))}
          </div>
          <input value={q.explanation ?? ""} onChange={(e) => update(i, { explanation: e.target.value })} placeholder="Explanation shown after the reveal (optional)" className="w-full rounded-xl border border-line bg-ink px-4 py-2 text-sm text-zinc-300 outline-none focus:border-brand" />
          {q.source && (
            <blockquote className="border-l-2 border-brand-2/60 pl-3 text-sm text-zinc-400">
              <span className="mr-1 text-xs font-semibold uppercase tracking-wider text-brand-2">From your material</span>“{q.source}”
            </blockquote>
          )}
        </Card>
      ))}

      <div className="flex flex-wrap gap-3">
        <Button variant="ghost" onClick={() => setQuestions((qs) => [...qs, blank(defaultTime)])}>+ Add question</Button>
        <div className="flex-1" />
        <Button onClick={create} disabled={!valid || busy !== null || !title.trim()}>
          {busy === "create" ? "Creating…" : `Create quiz (${questions.length})`}
        </Button>
      </div>
    </main>
  );
}

function TimeSelect({ value, onChange }: { value: number; onChange: (sec: number) => void }) {
  return (
    <select value={value} onChange={(e) => onChange(Number(e.target.value))} className="rounded-lg border border-line bg-ink px-2 py-1 text-sm text-zinc-200" title="Answer time">
      {TIME_LIMITS.map((s) => <option key={s} value={s}>{s} s</option>)}
    </select>
  );
}

// ---------------------------------------------------------------- live console

interface HostView {
  quiz: { id: string; title: string; code: string; total: number; questions: Question[] };
  state: LiveState;
  players: number;
  answered: number;
  reveal: RevealPayload | null;
  leaderboard: LeaderEntry[];
}

function HostConsole({ creds, onReset }: { creds: HostCreds; onReset: () => void }) {
  const [view, setView] = useState<HostView | null>(null);
  const [online, setOnline] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const joinOrigin = useJoinOrigin();
  const connected = useConnected();
  const now = useServerNow(view?.state.status === "question");

  const attach = useCallback(async () => {
    try {
      await syncClock();
      setView(await call<HostView>("host:attach", { quizId: creds.quizId, hostToken: creds.hostToken }));
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [creds]);

  useEffect(() => {
    socket.on("connect", attach);
    socket.on("question", (e: { state: LiveState }) => setView((v) => v && { ...v, state: e.state, reveal: null, answered: 0 }));
    socket.on("reveal", (r: RevealPayload) => setView((v) => v && { ...v, state: { ...v.state, status: "reveal" }, reveal: r, leaderboard: r.leaderboard, answered: r.answered }));
    socket.on("ended", (e: { leaderboard: LeaderEntry[] }) => setView((v) => v && { ...v, state: { ...v.state, status: "ended" }, leaderboard: e.leaderboard }));
    socket.on("stats", (s: { players: number; answered: number; online: number }) => {
      setOnline(s.online);
      setView((v) => v && { ...v, players: s.players, answered: v.state.status === "question" ? s.answered : v.answered });
    });
    if (socket.connected) attach();
    else socket.connect();
    return () => {
      socket.off("connect", attach);
      socket.off("question").off("reveal").off("ended").off("stats");
    };
  }, [attach]);

  async function act(event: "host:next" | "host:end") {
    setBusy(true);
    try {
      await call(event);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!view) {
    return (
      <main className="grid min-h-full place-items-center p-6 text-center">
        <div className="space-y-4">
          <p className="text-zinc-400">{error ?? "Connecting to your quiz…"}</p>
          {error && <Button variant="ghost" onClick={onReset}>Start a new quiz</Button>}
        </div>
      </main>
    );
  }

  const { state, quiz } = view;
  const q = state.qIndex >= 0 ? quiz.questions[state.qIndex] : null;
  const joinUrl = `${joinOrigin}/play?code=${quiz.code}`;
  const counts = view.reveal?.counts ?? [];
  const maxCount = Math.max(1, ...counts);

  return (
    <main className="mx-auto max-w-6xl space-y-6 px-5 py-8">
      <ConnectionBanner connected={connected} message="Host connection lost. Reconnecting… the quiz keeps its state." />
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm text-zinc-400">{quiz.title}</p>
          <p className="mt-1 text-sm text-zinc-500">
            Join at <span className="text-zinc-300">{joinUrl.replace(/^https?:\/\//, "")}</span>
          </p>
        </div>
        <div className="flex items-center gap-6">
          {state.status !== "lobby" && state.status !== "ended" && (
            <div className="rounded-lg bg-white p-1.5" title={`Late joiners: ${joinUrl}`}>
              <QRCodeSVG value={joinUrl} size={64} marginSize={0} />
            </div>
          )}
          <Stat label="Players" value={view.players} />
          {online !== null && <Stat label="Online" value={online} />}
          <div className="rounded-2xl border border-brand/40 bg-brand/10 px-5 py-2 text-center">
            <div className="text-xs uppercase tracking-widest text-zinc-400">Code</div>
            <div className="font-mono text-3xl font-black tracking-[0.25em]">{quiz.code}</div>
          </div>
        </div>
      </header>

      {error && <p className="rounded-lg bg-rose-500/10 px-3 py-2 text-sm text-rose-300">{error}</p>}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <Card className="min-h-[420px] space-y-6">
          {state.status === "lobby" && (
            <div className="flex h-full flex-col items-center justify-center gap-6 py-10 text-center">
              <h2 className="text-3xl font-bold">Scan to join</h2>
              <a href={joinUrl} target="_blank" rel="noreferrer" className="rounded-2xl bg-white p-4 shadow-2xl shadow-brand/20" title={joinUrl}>
                <QRCodeSVG value={joinUrl} size={220} marginSize={1} />
              </a>
              <p className="text-zinc-400">
                or go to <span className="text-zinc-200">{joinUrl.replace(/^https?:\/\//, "").replace(/\/play.*/, "")}</span> and enter <b className="font-mono text-zinc-200">{quiz.code}</b>
              </p>
              <p className="text-sm text-zinc-500">{quiz.total} questions ready · {view.players} joined</p>
              <Button onClick={() => act("host:next")} disabled={busy} className="px-8 py-3 text-lg">Start quiz</Button>
            </div>
          )}

          {(state.status === "question" || state.status === "reveal") && q && (
            <>
              <div className="flex items-center justify-between text-sm text-zinc-400">
                <span>Question {state.qIndex + 1} / {quiz.total} · {q.timeLimitSec ?? 10} s</span>
                <span>{view.answered} / {view.players} answered</span>
              </div>
              <h2 className="text-3xl font-bold leading-tight">{q.text}</h2>
              {state.status === "question" && (now < state.revealAt
                ? <p className="text-brand-2">Sending to players… revealing in {Math.ceil((state.revealAt - now) / 1000)}s</p>
                : <TimerBar now={now} revealAt={state.revealAt} endsAt={state.endsAt} />)}
              <div className="grid gap-3 sm:grid-cols-2">
                {q.options.map((o, i) => {
                  const isCorrect = i === q.correctIndex;
                  const revealed = state.status === "reveal";
                  return (
                    <div key={i} className={`relative overflow-hidden rounded-xl border px-4 py-3 ${revealed ? (isCorrect ? "border-emerald-400 bg-emerald-500/15" : "border-line opacity-60") : "border-line bg-white/[0.03]"}`}>
                      {revealed && <div className="absolute inset-y-0 left-0 bg-white/5" style={{ width: `${((counts[i] ?? 0) / maxCount) * 100}%` }} />}
                      <div className="relative flex items-center gap-3">
                        <span className={`grid h-7 w-7 place-items-center rounded-md text-sm font-bold ${OPTION_STYLES[i]}`}>{LETTERS[i]}</span>
                        <span className="flex-1">{o}</span>
                        {revealed && <span className="font-mono text-zinc-300">{counts[i] ?? 0}</span>}
                        {!revealed && isCorrect && <span className="text-xs text-emerald-400/70" title="Only you can see this">✓ answer</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
              {state.status === "reveal" && view.reveal?.explanation && <p className="text-zinc-400">{view.reveal.explanation}</p>}
              {q.source && (
                <blockquote className="border-l-2 border-brand-2/60 pl-3 text-sm text-zinc-400">
                  <span className="mr-1 text-xs font-semibold uppercase tracking-wider text-brand-2">Source</span>“{q.source}”
                </blockquote>
              )}
              {state.status === "reveal" && (
                <div className="flex justify-end gap-3">
                  <Button variant="danger" onClick={() => act("host:end")} disabled={busy}>End quiz</Button>
                  <Button onClick={() => act("host:next")} disabled={busy} className="px-6">
                    {view.reveal?.isLast || state.qIndex === quiz.total - 1 ? "Show final results" : "Next question →"}
                  </Button>
                </div>
              )}
            </>
          )}

          {state.status === "ended" && (
            <div className="flex flex-col items-center gap-4 py-12 text-center">
              <h2 className="text-4xl font-black">That's a wrap!</h2>
              {view.leaderboard[0] && <p className="text-xl text-zinc-300">🏆 {view.leaderboard[0].name} wins with {view.leaderboard[0].score.toLocaleString()} points</p>}
              <Button variant="ghost" onClick={onReset}>Host another quiz</Button>
            </div>
          )}
        </Card>

        <Leaderboard entries={view.leaderboard} title={state.status === "ended" ? "Final standings" : "Leaderboard"} />
      </div>
    </main>
  );
}

/** Phones can't reach "localhost": when the host is on it, use the server's LAN address for the join link and QR code. */
function useJoinOrigin() {
  const [origin, setOrigin] = useState(location.origin);
  useEffect(() => {
    if (!["localhost", "127.0.0.1"].includes(location.hostname)) return;
    api<{ joinOrigin: string | null }>("/api/meta")
      .then((m) => m.joinOrigin && setOrigin(m.joinOrigin))
      .catch(() => {});
  }, []);
  return origin;
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="text-center">
      <div className="text-2xl font-bold tabular-nums">{value.toLocaleString()}</div>
      <div className="text-xs uppercase tracking-widest text-zinc-500">{label}</div>
    </div>
  );
}
