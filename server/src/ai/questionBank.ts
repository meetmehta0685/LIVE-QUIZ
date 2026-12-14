import type { Question } from "../types.js";

/** Offline fallback so the app is fully usable without an API key. */
export const QUESTION_BANK: Question[] = [
  { text: "Which planet is known as the Red Planet?", options: ["Venus", "Mars", "Jupiter", "Mercury"], correctIndex: 1, explanation: "Iron oxide on its surface gives Mars its red colour." },
  { text: "What is the largest ocean on Earth?", options: ["Atlantic", "Indian", "Arctic", "Pacific"], correctIndex: 3, explanation: "The Pacific covers about a third of Earth's surface." },
  { text: "Who wrote 'Romeo and Juliet'?", options: ["Charles Dickens", "William Shakespeare", "Jane Austen", "Mark Twain"], correctIndex: 1 },
  { text: "What is the chemical symbol for gold?", options: ["Ag", "Gd", "Au", "Go"], correctIndex: 2, explanation: "From the Latin 'aurum'." },
  { text: "How many sides does a hexagon have?", options: ["5", "6", "7", "8"], correctIndex: 1 },
  { text: "Which language runs natively in web browsers?", options: ["Python", "Java", "JavaScript", "C#"], correctIndex: 2 },
  { text: "What is the capital of Japan?", options: ["Kyoto", "Osaka", "Tokyo", "Hiroshima"], correctIndex: 2 },
  { text: "Which gas do plants absorb from the air for photosynthesis?", options: ["Oxygen", "Nitrogen", "Carbon dioxide", "Hydrogen"], correctIndex: 2 },
  { text: "In which year did the first person walk on the Moon?", options: ["1965", "1969", "1972", "1959"], correctIndex: 1, explanation: "Apollo 11, July 1969." },
  { text: "What is the fastest land animal?", options: ["Lion", "Pronghorn", "Cheetah", "Greyhound"], correctIndex: 2 },
  { text: "How many bits are in a byte?", options: ["4", "8", "16", "32"], correctIndex: 1 },
  { text: "Which country hosted the 2016 Summer Olympics?", options: ["China", "UK", "Brazil", "Japan"], correctIndex: 2, explanation: "Rio de Janeiro, Brazil." },
];

export function sampleBank(count: number): Question[] {
  return [...QUESTION_BANK].sort(() => Math.random() - 0.5).slice(0, count);
}
