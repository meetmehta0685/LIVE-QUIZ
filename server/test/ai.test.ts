import { describe, expect, it } from "vitest";
import { isGrounded, promptExcerpt } from "../src/ai/material.js";
import { QuestionSchema, validateQuestions, type Brief } from "../src/ai/quizSpec.js";

const CHAPTER = `Photosynthesis takes place mainly in the leaves of green plants.
The green pigment chlorophyll absorbs sunlight, which provides the energy for the process.
During photosynthesis, carbon dioxide and water are converted into glucose and oxygen.
Stomata are tiny pores on the leaf surface through which gases are exchanged.`;

const brief: Brief = {
  kind: "material",
  req: { focus: "", count: 2, difficulty: "easy" },
  excerpt: CHAPTER,
  fullText: CHAPTER,
};

const q = (text: string, sourceQuote: string) => ({
  text,
  options: ["Chlorophyll", "Glucose", "Oxygen", "Stomata"],
  correctIndex: 0,
  explanation: "",
  sourceQuote,
});

describe("grounding check", () => {
  it("accepts a verbatim quote, ignoring case and punctuation", () => {
    expect(isGrounded("the green pigment Chlorophyll absorbs sunlight,", CHAPTER)).toBe(true);
  });

  it("accepts a quote broken across PDF lines", () => {
    const pdfish = CHAPTER.replace("absorbs sunlight", "absorbs\nsun-\nlight").replace("for the process", "for  the\nprocess");
    expect(isGrounded("The green pigment chlorophyll absorbs sunlight, which provides the energy for the process.", pdfish)).toBe(true);
  });

  it("rejects paraphrases and invented facts", () => {
    expect(isGrounded("Chlorophyll is the pigment that captures light energy in plants.", CHAPTER)).toBe(false);
    expect(isGrounded("Photosynthesis was discovered by Jan Ingenhousz in 1779.", CHAPTER)).toBe(false);
    expect(isGrounded("", CHAPTER)).toBe(false);
  });

  it("drops material questions whose evidence is not in the material, and keeps the quote on the rest", () => {
    const report = validateQuestions(
      [
        q("Which pigment absorbs sunlight?", "The green pigment chlorophyll absorbs sunlight, which provides the energy for the process."),
        q("Who discovered photosynthesis?", "Photosynthesis was discovered by Jan Ingenhousz in 1779."),
      ],
      brief,
    );
    expect(report.questions).toHaveLength(1);
    expect(report.rejected.ungrounded).toBe(1);
    expect(report.questions[0].source).toContain("chlorophyll absorbs sunlight");
    const correct = report.questions[0].options[report.questions[0].correctIndex];
    expect(correct).toBe("Chlorophyll"); // still right after the option shuffle
  });
});

describe("question rules", () => {
  const base = { text: "Which pigment absorbs sunlight?", options: ["A", "B", "C", "D"], correctIndex: 0 };

  it("defaults the time limit to 10 s and allows 5-30 s in 5 s steps", () => {
    expect(QuestionSchema.parse(base).timeLimitSec).toBe(10);
    for (const s of [5, 15, 30]) expect(QuestionSchema.parse({ ...base, timeLimitSec: s }).timeLimitSec).toBe(s);
    for (const s of [0, 7, 35]) expect(QuestionSchema.safeParse({ ...base, timeLimitSec: s }).success).toBe(false);
  });
});

describe("long material", () => {
  it("samples sections from across the whole text, not just the start", () => {
    const long = Array.from({ length: 4000 }, (_, i) => `Paragraph ${i} talks about topic ${i}.`).join("\n");
    const { excerpt, sampled } = promptExcerpt(long);
    expect(sampled).toBe(true);
    expect(excerpt.length).toBeLessThan(65_000);
    expect(excerpt).toContain("Paragraph 0 ");
    expect(excerpt).toMatch(/Paragraph 3[5-9]\d\d /); // reaches the end of the chapter
  });
});
