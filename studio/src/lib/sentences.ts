/** Inline tags like `[pause:0.5]` / `[speaker:2]`. */
const TAG = /\[[^\]\n]{1,40}\]/g;
/** Private-use placeholder: not a letter, so it does not hide a sentence break the way `[pause` (lowercase) does. */
const MASK = '\uE000';

/** Sentences of `text` (Intl.Segmenter), trimmed, empties dropped; inline tags stay in the sentence they precede. */
export function splitSentences(text: string, lang?: string): string[] {
  const tags: string[] = [];
  const masked = text.replace(TAG, (m) => {
    tags.push(m);
    return MASK;
  });
  const seg = new Intl.Segmenter(lang, { granularity: 'sentence' });
  return Array.from(seg.segment(masked), (s) => s.segment.replace(/\uE000/g, () => tags.shift() ?? '').trim()).filter(Boolean);
}
