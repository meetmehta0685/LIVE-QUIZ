import { networkInterfaces } from "node:os";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { z } from "zod";
import { GenerateRequest, MaterialRequest, QuestionSchema, generateQuestions } from "./ai/generateQuestions.js";
import { MAX_UPLOAD_BYTES, MaterialError, checkUseful, extractMaterial, promptExcerpt } from "./ai/material.js";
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

  /** Where phones should go to join: this machine's LAN address when the host is on localhost. */
  app.get("/api/meta", (_req, res) => {
    const lan = Object.values(networkInterfaces())
      .flat()
      .find((i) => i && i.family === "IPv4" && !i.internal)?.address;
    const webPort = process.env.WEB_PORT ?? "5173";
    res.json({ joinOrigin: process.env.PUBLIC_URL ?? (lan ? `http://${lan}:${webPort}` : null) });
  });

  /** AI authoring: topic -> validated draft questions for the host to review and edit. */
  app.post("/api/ai/questions", async (req, res) => {
    const body = GenerateRequest.parse(req.body);
    res.json(await generateQuestions({ kind: "topic", req: body }));
  });

  /**
   * AI authoring from the host's own material (a chapter as PDF/DOCX/TXT, or pasted text).
   * Questions must quote the material; any whose quote is not found in it are dropped.
   */
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  app.post("/api/ai/questions/from-material", upload.single("file"), async (req, res) => {
    const opts = MaterialRequest.parse(req.body);
    const fullText = req.file ? await extractMaterial(req.file) : checkUseful(String(req.body.text ?? ""));
    const { excerpt, sampled } = promptExcerpt(fullText);
    const result = await generateQuestions({ kind: "material", req: opts, excerpt, fullText });
    res.json({ ...result, material: { words: fullText.split(/\s+/).length, sampled } });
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
    if (err instanceof MaterialError) {
      res.status(422).json({ error: "material", message: err.message });
      return;
    }
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === "LIMIT_FILE_SIZE";
      res.status(tooBig ? 413 : 400).json({ error: "upload", message: tooBig ? "File is too large (max 10 MB)." : err.message });
      return;
    }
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
