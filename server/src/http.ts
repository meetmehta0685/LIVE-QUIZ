import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { GenerateRequest, QuestionSchema, generateQuestions } from "./ai/generateQuestions.js";
import { QuizError, type QuizEngine } from "./engine/QuizEngine.js";

const CreateQuiz = z.object({
  title: z.string().trim().min(1).max(80),
  questions: z.array(QuestionSchema).min(1).max(50),
});
const Join = z.object({ name: z.string().trim().min(1).max(24) });

export function mountHttpRoutes(app: express.Express, engine: QuizEngine, info: { store: string; db: string }) {
  app.use(cors());
  app.use(express.json({ limit: "200kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, ...info });
  });

  /** AI authoring: topic -> validated draft questions for the host to review and edit. */
  app.post("/api/ai/questions", async (req, res) => {
    const body = GenerateRequest.parse(req.body);
    res.json(await generateQuestions(body));
  });

  app.post("/api/quizzes", async (req, res) => {
    const body = CreateQuiz.parse(req.body);
    const meta = await engine.createQuiz(body.title, body.questions);
    res.status(201).json({ quizId: meta.id, code: meta.code, hostToken: meta.hostToken });
  });

  app.get("/api/quizzes/by-code/:code", async (req, res) => {
    const meta = await engine.findByCode(req.params.code);
    res.json({ quizId: meta.id, title: meta.title, code: meta.code });
  });

  app.post("/api/quizzes/:code/join", async (req, res) => {
    const { name } = Join.parse(req.body);
    const meta = await engine.findByCode(req.params.code);
    const player = await engine.join(meta.id, name);
    res.status(201).json({ quizId: meta.id, playerId: player.id, token: player.token, name: player.name });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof z.ZodError) {
      res.status(400).json({ error: "invalid", message: err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
      return;
    }
    if (err instanceof QuizError) {
      const status = { not_found: 404, forbidden: 403, conflict: 409, invalid: 400 }[err.code];
      res.status(status).json({ error: err.code, message: err.message });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "internal", message: "Something went wrong" });
  });

  return app;
}
