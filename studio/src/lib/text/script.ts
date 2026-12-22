/** `Name: line` (name up to 41 chars, no colon), as written by people and by the model's drafts. */
const NAME_LINE = /^(\S[^:]{0,40}):\s*(.+)$/;
const SPEAKER_LINE = /^\[speaker[: ](\d{1,2})\]\s*(.*)$/;

export interface ScriptLine {
  /** The cast member's name: a cast name when it matches one (case-insensitive), else as written, or "Speaker k". */
  name: string;
  /** k for a `[speaker:k]` line, else null. */
  speakerIndex: number | null;
  text: string;
}

export interface DraftLine {
  name: string;
  text: string;
  /** False for the last line while it may still be streaming (no newline after it yet). */
  done: boolean;
}

function castLookup(castNames: string[]): (name: string) => string | undefined {
  const byKey = new Map(castNames.map((n) => [n.trim().toLowerCase(), n]));
  return (name) => byKey.get(name.trim().toLowerCase());
}

/**
 * Parses a pasted script in `Name: line` and `[speaker:k] line` formats (mixable). A line in neither format
 * continues the previous line; text before the first speaker line is dropped.
 */
export function parseScript(text: string, castNames: string[] = []): ScriptLine[] {
  const cast = castLookup(castNames);
  const out: ScriptLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const spk = SPEAKER_LINE.exec(line);
    if (spk) {
      const k = Number(spk[1]);
      out.push({ name: `Speaker ${k}`, speakerIndex: k, text: spk[2].trim() });
      continue;
    }
    const named = NAME_LINE.exec(line);
    if (named) {
      const name = named[1].trim();
      out.push({ name: cast(name) ?? name, speakerIndex: null, text: named[2].trim() });
    } else if (out.length) {
      const last = out[out.length - 1];
      last.text = last.text ? `${last.text} ${line}` : line;
    }
  }
  return out.filter((l) => l.text);
}

/** Lines of a model-drafted dialogue (`Name: line`), keeping only lines spoken by a cast member. */
export function draftLines(text: string, castNames: string[]): DraftLine[] {
  const cast = castLookup(castNames);
  const rows = text.split(/\r?\n/);
  const out: DraftLine[] = [];
  rows.forEach((raw, i) => {
    const m = NAME_LINE.exec(raw.trim());
    const name = m ? cast(m[1]) : undefined;
    if (m && name) out.push({ name, text: m[2].trim(), done: i < rows.length - 1 });
  });
  return out;
}
