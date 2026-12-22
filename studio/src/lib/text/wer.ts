import { stripTags } from './tags';

export type AlignOp =
  | { op: 'ok'; ref: string; hyp: string }
  | { op: 'sub'; ref: string; hyp: string }
  | { op: 'del'; ref: string }
  | { op: 'ins'; hyp: string };

export interface Alignment {
  /** In reading order; insertions sit where the heard word fell. */
  ops: AlignOp[];
  /** Substitutions + deletions + insertions. */
  errors: number;
  refLen: number;
  /** errors / refLen (1 when the reference is empty and something was heard, 0 when both are empty). */
  rate: number;
  unit: 'WER' | 'CER';
}

/** NFKC, lowercase, tags removed, everything but letters, marks, numbers and apostrophes → space, spaces collapsed. */
export function normalize(text: string): string {
  return stripTags(text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘ʼ]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}']+/gu, ' ')
    .trim();
}

/** Text in a script scored by characters (Han, Hiragana, Katakana, Hangul). */
export function isCjk(text: string): boolean {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
}

const DIAG = 0;
const UP = 1; // deletion: a ref token with no heard token
const LEFT = 2; // insertion: a heard token with no ref token

/** Levenshtein alignment of the heard text against the script: by words, or by characters for CJK scripts. */
export function align(ref: string, hyp: string): Alignment {
  const unit = isCjk(ref) ? 'CER' : 'WER';
  // Words compare by their normalized key but are shown as written (casing, punctuation), so the diff reads like
  // the script; a written word that normalizes to several keys is shown as those keys.
  const tokens = (s: string): { keys: string[]; shown: string[] } => {
    if (unit === 'CER') {
      const chars = Array.from(normalize(s).replace(/\s+/g, ''));
      return { keys: chars, shown: chars };
    }
    const keys: string[] = [];
    const shown: string[] = [];
    for (const word of stripTags(s).normalize('NFKC').split(/\s+/)) {
      const parts = normalize(word).split(' ').filter(Boolean);
      for (const p of parts) {
        keys.push(p);
        shown.push(parts.length === 1 ? word : p);
      }
    }
    return { keys, shown };
  };
  const { keys: r, shown: rs } = tokens(ref);
  const { keys: h, shown: hs } = tokens(hyp);
  const n = r.length;
  const m = h.length;
  const dir = new Uint8Array((n + 1) * (m + 1));
  let prev = new Uint32Array(m + 1);
  let cur = new Uint32Array(m + 1);
  for (let j = 0; j <= m; j++) {
    prev[j] = j;
    dir[j] = LEFT;
  }
  for (let i = 1; i <= n; i++) {
    cur[0] = i;
    dir[i * (m + 1)] = UP;
    for (let j = 1; j <= m; j++) {
      const k = i * (m + 1) + j;
      if (r[i - 1] === h[j - 1]) {
        cur[j] = prev[j - 1];
        dir[k] = DIAG;
        continue;
      }
      // On equal cost a deletion or insertion beats a substitution, so matching words line up in the diff.
      const up = prev[j] + 1;
      const left = cur[j - 1] + 1;
      const sub = prev[j - 1] + 1;
      if (up <= left && up <= sub) {
        cur[j] = up;
        dir[k] = UP;
      } else if (left <= sub) {
        cur[j] = left;
        dir[k] = LEFT;
      } else {
        cur[j] = sub;
        dir[k] = DIAG;
      }
    }
    [prev, cur] = [cur, prev];
  }
  const errors = prev[m];
  const ops: AlignOp[] = [];
  for (let i = n, j = m; i > 0 || j > 0; ) {
    const d = dir[i * (m + 1) + j];
    if (i > 0 && j > 0 && d === DIAG) {
      ops.push(r[i - 1] === h[j - 1] ? { op: 'ok', ref: rs[i - 1], hyp: hs[j - 1] } : { op: 'sub', ref: rs[i - 1], hyp: hs[j - 1] });
      i--;
      j--;
    } else if (i > 0 && (d === UP || j === 0)) {
      ops.push({ op: 'del', ref: rs[i - 1] });
      i--;
    } else {
      ops.push({ op: 'ins', hyp: hs[j - 1] });
      j--;
    }
  }
  ops.reverse();
  return { ops, errors, refLen: n, rate: n ? errors / n : m ? 1 : 0, unit };
}
