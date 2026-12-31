import { listOrEmpty, trimmed } from '@/lib/fields';
const questions = [
  "What evidence backs the main claim?",
  "How do the key steps connect?",
  "Why does this insight matter now?",
  "What example clarifies the takeaway?",
  "How can I apply this idea today?",
  "Which detail should I double-check in the transcript?",
  "Where does the speaker justify this idea?",
  "What detail should I revisit in the transcript?",
  "Which statement deserves closer scrutiny?"
];

/** Stock questions fill gaps on screen. They are never saved as a video's own. */
export function withoutStockQuestions(list: string[]) {
  return list.filter(text => !questions.includes(text));
}

export function questionList(value: unknown[] | null | undefined) {
  return listOrEmpty(value).map(trimmed).filter(Boolean);
}

export function buildSuggestedQuestionFallbacks(
  count = 3, exclude: Iterable<string> = [], existing: Iterable<string> = [],
) {
  const used = new Set([...exclude, ...existing].map(text => text.trim().toLowerCase()));
  return questions.filter(text => !used.has(text.toLowerCase())).slice(0, count);
}
