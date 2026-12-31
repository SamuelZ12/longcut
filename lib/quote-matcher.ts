import type { TranscriptSegment } from '@/lib/types';

export function normalizeWhitespace(text: string) {
  return text.replace(/\s+/g, ' ').trim();
}

export function quoteKey({ timestamp, text }: { timestamp: string; text: string }) {
  return `${timestamp}|${normalizeWhitespace(text)}`;
}

const ignored = /[.,?"'‘’“”!—…–]/g;

export function normalizeForMatching(text: string) {
  return normalizeWhitespace(text.toLowerCase().replace(ignored, ''));
}

// Where the character at an offset of normalizeForMatching(text) sits in the text itself.
function originalOffset(text: string, offset: number) {
  let seen = 0;
  let space = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) {
      if (seen) space = 1;
      continue;
    }
    if (text[i].search(ignored) >= 0) continue;
    seen += space;
    space = 0;
    if (seen >= offset) return i;
    seen += text[i].toLowerCase().length;
  }
  return text.length;
}

function words(text: string) {
  return text.split(' ').filter(word => word.length > 2);
}

export function buildTranscriptIndex(transcript: TranscriptSegment[]) {
  const original = transcript.map(segment => segment.text);
  const normalized = original.map(normalizeForMatching);
  const byWord = new Map<string, number[]>();
  normalized.forEach((text, i) => {
    for (const word of words(text)) {
      const positions = byWord.get(word) ?? [];
      positions.push(i);
      byWord.set(word, positions);
    }
  });
  return {
    original, byWord,
    exact: literalMatcher(original, original, 'exact', 1),
    normalized: literalMatcher(original, normalized, 'normalized', 0.95),
  };
}

export type TranscriptIndex = ReturnType<typeof buildTranscriptIndex>;

function literalMatcher(original: string[], lines: string[], matchStrategy: 'exact' | 'normalized', similarity: number) {
  const text = lines.join(' ');
  return (target: string, from = 0, lastStart = lines.length - 1) => {
    let pos = 0;
    for (let i = 0; i < from && i < lines.length; i++) pos += lines[i].length + 1;
    const start = text.indexOf(target, pos);
    if (start < 0 || !target.length) return null;

    const end = start + target.length;
    let startSegmentIdx = -1;
    let startCharOffset = 0;
    for (let i = from; i < lines.length && (i <= lastStart || startSegmentIdx >= 0); i++) {
      const next = pos + lines[i].length;
      if (start >= pos && start < next) {
        startSegmentIdx = i;
        const offset = matchStrategy === 'exact' ? start - pos : originalOffset(original[i], start - pos);
        startCharOffset = Math.min(offset, original[i].length - 1);
      }
      // When an exact quote includes the separator, end it at the preceding caption.
      const endsHere = end > pos && end <= next;
      if (startSegmentIdx >= 0 && (endsHere || (matchStrategy === 'exact' && end === next + 1))) {
        const endCharOffset = end >= next ? original[i].length
          : matchStrategy === 'exact' ? end - pos : originalOffset(original[i], end - pos - 1) + 1;
        return {
          found: true, startSegmentIdx, endSegmentIdx: i, startCharOffset,
          endCharOffset,
          matchStrategy, similarity, confidence: similarity,
        };
      }
      pos = next + 1;
    }
    return null;
  };
}

function trigrams(text: string) {
  const grams = new Set<string>();
  for (let i = 0; i + 3 <= text.length; i++) grams.add(text.slice(i, i + 3));
  return grams;
}

function similarityTo(target: string) {
  const compact = target.replace(/\s/g, '');
  const expected = trigrams(compact);
  return (text: string) => {
    const actual = normalizeForMatching(text).replace(/\s/g, '');
    if (!actual || !compact) return 0;
    if (actual.length < 3 || !expected.size) return actual.includes(compact) || compact.includes(actual) ? 0.8 : 0;
    const grams = trigrams(actual);
    let common = 0;
    for (const gram of expected) if (grams.has(gram)) common++;
    return common / (expected.size + grams.size - common);
  };
}

export function findTextInTranscript(
  index: TranscriptIndex,
  target: string,
  { startIdx = 0, minSimilarity = 0.85, maxSegmentWindow = 30 } = {},
) {
  const literal = index.exact(target, startIdx) ?? index.normalized(normalizeForMatching(target), startIdx);
  if (literal) return literal;

  const normalized = normalizeForMatching(target);
  const terms = words(normalized);
  const scores = new Map<number, number>();
  for (const word of terms) {
    for (const i of index.byWord.get(word) ?? []) {
      if (i >= startIdx) scores.set(i, (scores.get(i) ?? 0) + 1);
    }
  }

  const similarityToTarget = similarityTo(normalized);
  const candidates = [...scores].sort((a, b) => b[1] - a[1]).slice(0, 15);
  for (const [candidate, score] of candidates) {
    const start = Math.max(startIdx, candidate - 2);
    const end = Math.min(index.original.length - 1, candidate + maxSegmentWindow);
    let text = '';
    for (let i = start; i <= end; i++) {
      text += ' ' + index.original[i];
      const similarity = similarityToTarget(text);
      if (similarity >= minSimilarity) {
        return {
          found: true, startSegmentIdx: start, endSegmentIdx: i,
          startCharOffset: 0, endCharOffset: index.original[i].length,
          matchStrategy: 'fuzzy-ngram', similarity, confidence: Math.min(1, score / terms.length),
        };
      }
    }
  }
  return null;
}
