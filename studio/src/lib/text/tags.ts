/** Pause bucket lower edges in seconds (zonos3/config.py PAUSE_EDGES); a pause under 0.35 s is read as plain text. */
export const PAUSE_EDGES = [0.35, 0.5, 0.65, 0.85, 1.15, 1.5, 2, 2.8, 3.7, 5] as const;

/** Mirrors zonos3/tokenizer.py `_SPECIAL_SURFACE`: groups 1 backchannel, 2 speaker k, 3 pause seconds. */
const TAG_RE = /\[(backchannel:)?speaker[: ](\d{1,2})\]|\[pause:(\d+(?:\.\d+)?)s?\]/g;

export interface Tag {
  start: number;
  end: number;
  kind: 'pause' | 'speaker' | 'backchannel';
  /** Seconds for a pause, k for a speaker or backchannel. */
  value: number;
  /** Pause ≥ 0.35 s; speaker k in 1–16. Invalid tags are read by the model as plain text. */
  valid: boolean;
  /** Pauses only: the lower edge (s) of the bucket the model hears, e.g. 2.4 → 2. */
  bucket?: number;
}

/** The bucket's lower edge in seconds, or null under the smallest edge (as `pause_bucket` in zonos3/config.py). */
export function pauseBucket(seconds: number): number | null {
  let edge: number | null = null;
  for (const e of PAUSE_EDGES) if (e <= seconds + 1e-9) edge = e;
  return edge;
}

export function scanTags(text: string): Tag[] {
  const out: Tag[] = [];
  for (const m of text.matchAll(TAG_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (m[3] !== undefined) {
      const value = Number(m[3]);
      const bucket = pauseBucket(value);
      out.push(bucket === null ? { start, end, kind: 'pause', value, valid: false } : { start, end, kind: 'pause', value, valid: true, bucket });
    } else {
      const value = Number(m[2]);
      out.push({ start, end, kind: m[1] ? 'backchannel' : 'speaker', value, valid: value >= 1 && value <= 16 });
    }
  }
  return out;
}

/**
 * Removes speaker/backchannel tags (and pause tags unless `keepPauses`), then tidies the spaces they leave:
 * runs of spaces collapse, and lines are trimmed. Newlines are kept.
 */
export function stripTags(text: string, opts: { keepPauses?: boolean } = {}): string {
  return text
    .replace(TAG_RE, (tag, _bc, _k, pause) => (opts.keepPauses && pause !== undefined ? tag : ' '))
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/ *\n */g, '\n')
    .trim();
}

/** Whether the text holds a pause tag the model reads as a timed gap (≥ 0.35 s). */
export function hasPause(text: string): boolean {
  return scanTags(text).some((t) => t.kind === 'pause' && t.valid);
}

/**
 * The 65 sound events the model was trained on (the names of zonos3/tags.py TAG_VOCAB), voice sounds first. The server
 * respells other spellings (`[laughs]` → `[Laughter]`) and reads any other bracketed words as a sound event too.
 */
export const SOUND_TAGS = [
  'Laughter', 'Chuckle', 'Giggle', 'Snicker', 'Cackle',
  'Breath', 'Heavy Breath', 'Exhale', 'Sigh', 'Gasp', 'Pant', 'Yawn', 'Cough', 'Sneeze', 'Sniff', 'Throat Clearing',
  'Snort', 'Hiss', 'Moan', 'Groan', 'Grunt', 'Growl', 'Whimper', 'Sob', 'Cry', 'Scream', 'Shriek', 'Shout', 'Whisper',
  'Humming', 'Kiss', 'Gag', 'Gulp', 'Hiccup', 'Snoring', 'Mouth Sound', 'Shush',
  'Pff', 'Phew', 'Tsk', 'Grr', 'Argh', 'Psst', 'Hmph', 'Scoff',
  'Short Pause', 'Long Pause', 'Pause', 'Hesitation', 'Crosstalk',
  'Music', 'Human Sounds', 'Environmental Sounds', 'Noise', 'Speech', 'Silence', 'Lyric', 'Buzzer',
  'Unintelligible Speech', 'Sound Effect', 'Beep', 'Bleep', 'Applause', 'Cheer', 'Click',
] as const;

const SOUND_RE = new RegExp(`\\[(?:${SOUND_TAGS.join('|')})\\]`, 'gi');

/** Spans of the trained sound tags in `text`, in any letter case. */
export function scanSoundTags(text: string): { start: number; end: number }[] {
  return [...text.matchAll(SOUND_RE)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/** Whether the `[` menu entry `label` matches `typed` (the text after `[`): a case-insensitive prefix of the entry or of
 * one of its words, so `laugh` finds `[Laughter]` and `clear` finds `[Throat Clearing]`. */
export function tagMatches(label: string, typed: string): boolean {
  const q = typed.toLowerCase();
  const name = label.slice(1, -1).toLowerCase();
  return name.startsWith(q) || name.split(' ').some((w) => w.startsWith(q));
}
