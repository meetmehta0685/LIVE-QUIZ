import mammoth from "mammoth";
import { extractText, getDocumentProxy } from "unpdf";

/**
 * Study material handling: text extraction from uploads, choosing what fits in a prompt,
 * and the grounding check that verifies a model's quoted evidence really is in the material.
 */

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
/** Characters of material sent to the model. Free models accept far more, but latency grows with it. */
const PROMPT_BUDGET_CHARS = 60_000;
const MIN_USEFUL_CHARS = 200;

export class MaterialError extends Error {}

export async function extractMaterial(file: { buffer: Buffer; originalname: string; mimetype: string }): Promise<string> {
  const name = file.originalname.toLowerCase();
  let text: string;
  if (name.endsWith(".pdf") || file.mimetype === "application/pdf") {
    const pdf = await getDocumentProxy(new Uint8Array(file.buffer));
    text = (await extractText(pdf, { mergePages: true })).text;
  } else if (name.endsWith(".docx") || file.mimetype.includes("officedocument.wordprocessingml")) {
    text = (await mammoth.extractRawText({ buffer: file.buffer })).value;
  } else if (/\.(txt|md|markdown|csv)$/.test(name) || file.mimetype.startsWith("text/")) {
    text = file.buffer.toString("utf8");
  } else {
    throw new MaterialError("Unsupported file type. Upload a PDF, DOCX, TXT or Markdown file.");
  }
  return checkUseful(text);
}

export function checkUseful(raw: string): string {
  const text = raw.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (text.length < MIN_USEFUL_CHARS) {
    throw new MaterialError(
      "Couldn't find enough text in that material. If it's a scanned PDF (images of pages), paste the text instead.",
    );
  }
  return text;
}

/**
 * Pick what to show the model. Short material is sent whole; long material is sampled as
 * evenly spaced sections so questions cover the whole chapter, not only its opening pages.
 */
export function promptExcerpt(text: string): { excerpt: string; sampled: boolean } {
  if (text.length <= PROMPT_BUDGET_CHARS) return { excerpt: text, sampled: false };
  const sections = 8;
  const per = Math.floor(PROMPT_BUDGET_CHARS / sections);
  const stride = Math.floor(text.length / sections);
  const parts: string[] = [];
  for (let i = 0; i < sections; i++) {
    let start = i * stride;
    const para = text.lastIndexOf("\n", start);
    if (para > start - 2000 && para >= 0) start = para + 1; // begin on a paragraph boundary when one is near
    parts.push(text.slice(start, start + per).trim());
  }
  return { excerpt: parts.join("\n\n[…]\n\n"), sampled: true };
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[‘’‚‛]/g, "'")
    .replace(/[“”„‟]/g, '"')
    .replace(/[‐-―]/g, "-")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/**
 * Is the quote really in the material? Exact match after normalising case, punctuation and
 * whitespace; otherwise at least 85% of the quote's 4-word sequences must appear in the text
 * (tolerates PDF line-break artefacts and a dropped word, rejects paraphrase and invention).
 */
export function isGrounded(quote: string, material: string): boolean {
  const q = normalize(quote);
  if (q.split(" ").length < 4) return false;
  const m = normalize(material);
  if (m.includes(q)) return true;
  // PDF hyphenation ("sun-\nlight") and odd spacing: compare with all separators removed.
  if (m.replace(/ /g, "").includes(q.replace(/ /g, ""))) return true;
  const shingles = (s: string) => {
    const w = s.split(" ");
    const out: string[] = [];
    for (let i = 0; i + 4 <= w.length; i++) out.push(w.slice(i, i + 4).join(" "));
    return out;
  };
  const qs = shingles(q);
  const ms = new Set(shingles(m));
  return qs.filter((s) => ms.has(s)).length / qs.length >= 0.85;
}
