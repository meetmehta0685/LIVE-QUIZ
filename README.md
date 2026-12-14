# Nine O'Clock Quiz: a live quiz game

A live quiz show. The host types a topic, **AI drafts the questions using every free model on OpenRouter**, and the host reviews and edits them, then runs the show. Players join by **scanning a QR code** on the host screen. Everyone sees each question at the same moment, with an answer timer the host sets per question (**5–30 s**, default 10 s). Teachers can also **upload a chapter (PDF, DOCX, TXT) and get questions drawn only from that material**, each backed by a quoted sentence the server checks against the upload. Fast correct answers score more, and a live leaderboard updates after every question. A player whose connection drops picks up exactly where they left off.

**Stack:** TypeScript end to end. React 19 + Vite + Tailwind on the client. Node + Express + Socket.IO on the server. **Redis** holds the live game state (atomic Lua scripts), **Postgres** holds the durable record (written behind the live path), and **OpenRouter's free models** do question authoring (optionally the Claude API as well).

---

## Quick start

Requires Node 20+ and Docker.

```bash
docker compose up -d                 # Redis + Postgres
cp .env.example server/.env          # add OPENROUTER_API_KEY (free) for AI generation
npm install
npm run dev                          # server :4000, web :5173
```

Open **http://localhost:5173**. Use one tab as the host (**Host a quiz**). Open the join link in a few other tabs or on phones on the same Wi-Fi; Vite prints a Network URL.

* **No Docker?** Leave `REDIS_URL` and `DATABASE_URL` empty in `server/.env`. The server then runs on an in-memory store with the same behaviour, in one process.
* **No API key?** Generation falls back to a built-in question bank and the UI says so. Everything else works.
* `npm run probe-models -w server` checks each free OpenRouter model once and reports which ones can produce valid quiz questions.

```bash
npm test                             # 38 tests: engine rules against BOTH the memory store and real Redis, plus AI grounding
npm run loadtest -- 1000             # 1,000 real WebSocket players against the running server
```

---

## How the requirements are met

| Requirement | How |
|---|---|
| **Everyone gets the question at the same moment** | The server pushes each question **1.5 s early** with `revealAt`, a server timestamp. Clients sync their clocks NTP-style (`time:sync`, keeping the lowest-latency of 5 samples) and reveal at `revealAt` on the server's clock. Slow phones receive the question before the reveal, and wrong phone clocks don't matter. |
| **Nobody answers after time runs out** | Only the **server clock** counts. The answer's arrival time is checked against `endsAt + 300 ms grace` (for answers in flight at the buzzer) inside a Redis Lua script. Answers before `revealAt` are rejected as `early`. |
| **Nobody answers twice** | `HSETNX answers:{q} playerId` sits in the **same atomic script** as the deadline check and the `ZINCRBY` scoring, so there is no window between "is this the first answer?" and "count it". The client can therefore retry safely on a weak network: a resend gets `duplicate`, never a second score. |
| **Scores are counted fairly** | 500 points for a correct answer + up to 500 speed bonus, decaying linearly from `revealAt` (the same instant for everyone) over *that question's* answer window, so a 30 s question rewards speed as fairly as a 5 s one. Correctness is **never leaked early**: the answer ack says only "accepted", and the player's points aren't shown until the question closes. |
| **Live leaderboard after each question** | A Redis sorted set (`ZINCRBY` on each answer, `ZREVRANGE` top 10 when a question closes). Each player is pushed their own score and rank. The host also sees live join and answer counts, throttled to 4 updates a second. |
| **Players who drop out pick up where they left off** | When a player joins, they get an unguessable session token, kept in `localStorage`. On every socket (re)connect the client sends `player:resume` and gets a full snapshot from the server: score, rank, the open question, the remaining time and *their already-locked answer*. Reconnecting works on any server instance. |
| **Per-question timer** | The host picks 5–30 s (in 5 s steps) per question, or sets all at once. The deadline is stored in Redis with the question, so the close timer, deadline checks and speed bonus all follow it. Values outside the allowed set are rejected by the API. |
| **Joining** | The lobby shows a large QR code, and a small one stays in the corner for late joiners. When the host opens the app on `localhost`, the server returns this machine's LAN address (`/api/meta`), so phones on the same Wi-Fi can actually open the link. Set `PUBLIC_URL` when deployed. |
| **Exactly-once state changes** | Question open → close and the host's "next" are **compare-and-set** transitions on `(status, qIndex)`. A double-clicked "Next", or a timer racing a recovery, advances or closes exactly once. |
| **Server crash mid-question** | All state lives in Redis. If the instance that owned a close timer dies, the next reader (a host or player snapshot) notices the question is overdue and closes it (`closeIfOverdue`). |

---

## Where the AI fits

**AI writes the content. Deterministic code runs the game.** This split is deliberate:

1. **Authoring, not adjudication.** `POST /api/ai/questions` turns a topic into a draft. Correct answers are fixed by the host before a question goes live, and scoring is plain server code. A model never decides who wins.
2. **Every free model, chained.** The server discovers OpenRouter's free text models live (`/api/v1/models`, cached for 10 min; the free list changes often, so it is never hard-coded). It orders them by how tightly their output can be controlled: JSON-schema structured output first, then JSON mode, then plain prompting, with the `openrouter/free` router last. It tries them one after another until the quiz is full. A model that is rate-limited, down, slow or returns bad output just hands over to the next one; partial results are kept and topped up, and failing models are moved to the back of the queue for a short cooldown. Claude (`ANTHROPIC_API_KEY`) is an optional extra step; the built-in question bank is used only if *no* model could produce valid questions. The UI names the model(s) that wrote the draft.
   * Probe on 2026-12-14: 9 of 12 free models produced valid quizzes. The two Gemma models were rate-limited upstream (429), and `scaledown/toolcall` only accepts tool calls.
3. **Validate, don't trust.** The output is checked against stricter rules than the model's schema: exactly 4 distinct options, a correct index within range, and length limits. Invalid questions are dropped and reported back to the host.
4. **Remove model bias.** LLMs tend to put the right answer in early positions, so options are shuffled server-side to make position carry no signal.
5. **The host stays in control.** Drafts land in an editor: rewrite, re-mark the correct answer, delete, add. Nothing goes live unreviewed.
6. **Never on the live path.** Generation happens before the show. LLM latency or an outage can never touch the 10-second window.
7. **Questions from the host's own material.** A teacher uploads a chapter (PDF, DOCX, TXT/Markdown up to 10 MB) or pastes text, with an optional focus ("only the section on aquifers").
   * **Extraction:** `unpdf` for PDF, `mammoth` for DOCX. Scanned PDFs (no text layer) get a clear "paste the text instead" message.
   * **Coverage:** material up to ~60k characters goes in whole. Longer material is sampled as evenly spaced sections, so questions cover the whole chapter, not just page 1.
   * **Grounding:** the prompt allows only facts from the material, and each question must return `sourceQuote`, a sentence copied word-for-word from it. The server **checks that quote against the uploaded text** (normalised for case and punctuation; tolerant of PDF hyphenation and line breaks; at least 85% of its 4-word sequences must match). Questions whose evidence can't be found are dropped and counted in the warning. This catches invented facts that schema validation can't.
   * **Review:** the host sees the source sentence under each draft question, and players see it after the reveal ("From the material: …"), which turns each question into a short lesson.
   * **Privacy:** the UI warns that material goes to free third-party models, which may log it. Material briefs never fall back to generic trivia.
8. **Fail soft.** Only when every model has failed does generation fall back to the built-in question bank, with a visible warning. The topic is passed as delimited data in the prompt, not as instructions.

---

## Architecture

```
   phones / browsers (React)                          host studio (React)
          │  WebSocket (Socket.IO): resume, answer, time:sync   │ host:attach / next / end
          ▼                                                     ▼
 ┌──────────────────────────────────────────────────────────────────────┐
 │ Socket gateway (stateless; identity = token, re-sent on reconnect)   │
 │ QuizEngine: rules, CAS transitions, close timers, lazy recovery      │ ◄── REST: create quiz, join,
 │ HTTP API (Express)                                                   │     AI draft (OpenRouter)
 └───────────────┬──────────────────────────────────────┬───────────────┘
                 │ Lua: submit / transition (atomic)    │ write-behind after each question
                 ▼                                      ▼
        Redis: live state, answers, scores,       Postgres: quizzes, answers,
        pub/sub fan-out across instances          results (durable record)
```

* `server/src/engine/QuizEngine.ts` holds the game rules. It is stateless apart from local timers, and talks to a `Store` interface and a `Broadcaster` interface.
* `server/src/store/RedisStore.ts` holds the production store: the two Lua scripts (`SUBMIT_LUA`, `TRANSITION_LUA`) are the heart of the fairness rules.
* `server/src/store/MemoryStore.ts` is a reference implementation with the same contract. **The same test suite runs against both stores**, which shows the Lua behaves exactly like the reference.
* `server/src/socket.ts` is the real-time gateway. With Redis present, the Socket.IO Redis adapter fans broadcasts out across instances.
* `server/src/ai/` holds the AI layer: `quizSpec.ts` (prompt, schema, validation), `providers/openrouter.ts` (free-model discovery and chain), `providers/anthropic.ts` (optional Claude), and `generateQuestions.ts` (provider order).
* `web/src/pages/Play.tsx` is the player app (clock-synced reveal, idempotent retries, reconnect banner); `Host.tsx` is the AI-assisted builder and live console.

### Event protocol

| Direction | Event | Payload |
|---|---|---|
| client → server | `player:resume` | `{quizId, token}` → full snapshot |
| client → server | `answer:submit` | `{qIndex, choice}` → `ok \| duplicate \| late \| early \| closed` |
| client → server | `time:sync` | → server epoch ms |
| host → server | `host:attach`, `host:next`, `host:end` | host token is checked on attach |
| server → all | `question` | `{state:{revealAt,endsAt,qIndex}, question}` (no answer) |
| server → all | `reveal` | correct index, per-option counts, top 10 |
| server → player | `me` | own points, total, rank |
| server → host | `stats` | players, online, answered (≤ 4/s) |
| server → all | `ended` | final top 10 |

### Measured locally (M-series laptop, one Node process, Docker Redis)

```
Load test: 1000 players against http://localhost:4000
  joined + connected 1000 players in 414ms
  3000 submissions in 113ms: {"ok":1000,"duplicate":2000}
  ack latency p50=64ms p95=94ms p99=98ms
  reveal: answered=1000 counts=[250,250,250,250]
  PASS  exactly one accepted answer per player
  PASS  every retry rejected as duplicate
  PASS  no late/closed rejections
  PASS  reveal counted every player once
  PASS  correct answers scored
  PASS  reconnected players kept their score
```

---

## Design note: 100,000 players answering at the same moment

1. **Separate connections from game logic.** About 100k WebSockets spread across ~15–20 stateless gateway nodes (5–8k sockets each) behind an L4 load balancer. Gateways hold no game state, and identity is a token re-sent on reconnect, so a phone that drops can land on any node. Broadcasts fan out **once per gateway**, via Redis pub/sub or NATS, and each gateway fans out to its own sockets, so a question costs ~20 internal messages, not 100k.
2. **Make "the same moment" a timestamp, not a network race.** Push the question 1–2 s ahead with a server `revealAt`, and have clients reveal on an NTP-synced clock (as built). To stop a modified client from peeking during the lead time, send the question **encrypted** ahead of time and broadcast only the 16-byte key at `revealAt`. That tiny message arrives almost instantly everywhere.
3. **Absorb the answer burst with atomic, sharded, batched writes.** 100k answers land within ~10 s, with peaks of tens of thousands a second. Gateways stamp the arrival time (the clock that counts), then batch answers every ~20 ms into one Lua call per batch (`HSETNX` + score in one step, as built). Answer keys are sharded by player-id hash across a Redis Cluster so no single key is hot. Deadline and duplicate checks stay atomic per player, so batching never weakens fairness.
4. **Compute the leaderboard per question, not per answer.** Scores accumulate in a sorted set (sharded with a merge step if needed). When a question closes, read the top 10 once and broadcast it once. Exact per-player rank is `ZREVRANK` (O(log n)) pushed through each player's gateway; alternatively, send a score histogram so each phone works out "you're in the top 4%" locally, with no per-player query at all.
5. **Redis is the truth during the show, Postgres the record after it.** Redis runs with a replica and AOF (fsync every second). After each question, answers flow through a stream into batched, idempotent Postgres inserts (`ON CONFLICT DO NOTHING`, as built), entirely off the 10-second path. Question timers are owned by one "conductor" process holding a Redis lease. If it dies, a standby takes the lease, and the lazy overdue-close (as built) covers the gap.
6. **It's at 9 pm every day, so prepare for it.** Pre-scale gateways at 8:45, serve the client from a CDN, and generate and review AI questions hours earlier (never on the live path). Rate-limit per token, and rehearse with a 100k simulated-client load test (`scripts/loadtest.ts` scaled out). Watch answer-ack p99, late-rejection rate and reconnect rate as the health signals.

---

## Trade-offs and next steps

* **Close timers** live in the process that opened the question; crash recovery is lazy (on the next read). At scale, add the leased conductor (note 5).
* **Per-player result push** uses `fetchSockets()` plus one Redis read per player: fine at thousands, and the histogram approach (note 4) replaces it at 100k.
* **The question text arrives 1.5 s before the reveal.** Early answers are rejected, but a modified client could read the question early. The fix is encryption with a key released at reveal (note 2).
* **Ties** are broken by sorted-set member order. Adding cumulative answer time as a tie-breaker is a small change to the score encoding.
* **Connection storms:** opening thousands of sockets in the same millisecond from one machine overflows the OS listen backlog (macOS default `somaxconn` = 128), so the load test joins in waves of 100. In production: raise `somaxconn`, spread gateways, and add jittered client reconnect backoff (Socket.IO's default is randomised).
* **Possible extras:** an AI recap after the quiz ("hardest question", per-player highlights), image questions, and a QR code on the host screen.

## Project layout

```
docker-compose.yml        Redis + Postgres
server/
  src/engine/             QuizEngine (rules), scoring
  src/store/              Store interface, RedisStore (Lua), MemoryStore
  src/persistence/        Postgres write-behind repository
  src/ai/                 OpenRouter free-model chain, optional Claude, fallback bank
  src/socket.ts           real-time gateway     src/http.ts  REST API
  test/engine.test.ts     rules suite, run against both stores
  scripts/loadtest.ts     N-player WebSocket load + reconnect test
  scripts/probe-models.ts check every free OpenRouter model
  test/ai.test.ts         grounding check, timer rules, long-material sampling
web/
  src/pages/              Home, Host (AI builder + live console), Play
  src/lib/socket.ts       socket client, clock sync
```
