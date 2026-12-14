import { useState } from "react";
import { navigate } from "../App";
import { ArrowRight, Button, FIELD } from "../components/ui";

export default function Home() {
  const [code, setCode] = useState("");
  return (
    <main className="mx-auto flex min-h-full max-w-5xl flex-col justify-center gap-14 px-5 py-12 sm:px-8">
      <div className="grid items-end gap-10 lg:grid-cols-[1.25fr_1fr] lg:gap-16">
        <header>
          <h1 className="font-display text-7xl font-extrabold uppercase leading-[0.88] tracking-[-0.01em] sm:text-8xl">
            Nine O’Clock Quiz
          </h1>
          <p className="mt-6 max-w-md text-lg text-muted">
            Live at 9 PM. 10 seconds per question. Faster correct answers score more. Drop out? Come back and carry on where you left off.
          </p>
        </header>

        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.trim()) navigate(`/play?code=${encodeURIComponent(code.trim().toUpperCase())}`);
          }}
        >
          <label htmlFor="home-code" className="font-semibold">Join a game</label>
          <input
            id="home-code"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="GAME CODE"
            maxLength={6}
            autoComplete="off"
            className={`${FIELD} py-3 text-center font-display text-4xl font-extrabold tracking-[0.3em]`}
          />
          <Button type="submit" disabled={code.trim().length < 6} className="py-3 text-lg">Join</Button>
        </form>
      </div>

      <div className="flex flex-col gap-4 border-t border-line pt-8 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="font-semibold">Host a quiz</h2>
          <p className="mt-1 max-w-lg text-muted">Type a topic and AI drafts the questions. You review and edit them, then run the show live.</p>
        </div>
        <Button variant="ghost" onClick={() => navigate("/host")} className="shrink-0">
          Open host studio <ArrowRight />
        </Button>
      </div>
    </main>
  );
}
