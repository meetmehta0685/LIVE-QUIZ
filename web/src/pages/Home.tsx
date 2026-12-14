import { useState } from "react";
import { navigate } from "../App";
import { Button, Card } from "../components/ui";

export default function Home() {
  const [code, setCode] = useState("");
  return (
    <main className="mx-auto flex min-h-full max-w-4xl flex-col justify-center gap-10 px-5 py-12">
      <header className="text-center">
        <p className="mb-3 text-sm font-semibold uppercase tracking-[0.3em] text-brand-2">Live · 9 PM</p>
        <h1 className="text-5xl font-black tracking-tight sm:text-6xl">Nine O'Clock Quiz</h1>
        <p className="mx-auto mt-4 max-w-xl text-zinc-400">
          10 seconds per question. Faster correct answers score more. Drop out? Come back and carry on where you left off.
        </p>
      </header>
      <div className="grid gap-5 sm:grid-cols-2">
        <Card className="flex flex-col gap-4">
          <h2 className="text-xl font-bold">Join a game</h2>
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (code.trim()) navigate(`/play?code=${encodeURIComponent(code.trim().toUpperCase())}`);
            }}
          >
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="GAME CODE"
              maxLength={6}
              className="rounded-xl border border-line bg-ink px-4 py-3 text-center font-mono text-2xl tracking-[0.4em] outline-none focus:border-brand"
            />
            <Button type="submit" disabled={code.trim().length < 6}>Join</Button>
          </form>
        </Card>
        <Card className="flex flex-col gap-4">
          <h2 className="text-xl font-bold">Host a quiz</h2>
          <p className="flex-1 text-zinc-400">
            Type a topic and Claude drafts the questions. You review and edit them, then run the show live.
          </p>
          <Button variant="ghost" onClick={() => navigate("/host")}>Open host studio →</Button>
        </Card>
      </div>
    </main>
  );
}
