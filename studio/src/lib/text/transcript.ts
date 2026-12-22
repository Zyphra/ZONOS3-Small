import { scanTags } from './tags';

export type SegmentPart = { text: string } | { pause: number };

export interface Segment {
  /** k of the `[speaker:k]` tag that opens the segment; null for text before any tag. */
  speaker: number | null;
  /** Opened by `[backchannel:speaker:k]`. */
  backchannel?: true;
  parts: SegmentPart[];
}

/**
 * Splits a transcript at its valid speaker tags; valid pause tags become `{pause}` parts. Text parts are trimmed,
 * empty parts and empty segments are dropped, and invalid tags stay as text.
 */
export function segments(text: string): Segment[] {
  const out: Segment[] = [];
  let seg: Segment = { speaker: null, parts: [] };
  let pos = 0;
  const pushText = (s: string) => {
    const t = s.trim();
    if (t) seg.parts.push({ text: t });
  };
  for (const tag of scanTags(text)) {
    if (!tag.valid) continue;
    pushText(text.slice(pos, tag.start));
    pos = tag.end;
    if (tag.kind === 'pause') {
      seg.parts.push({ pause: tag.value });
      continue;
    }
    if (seg.parts.length) out.push(seg);
    seg = tag.kind === 'backchannel' ? { speaker: tag.value, backchannel: true, parts: [] } : { speaker: tag.value, parts: [] };
  }
  pushText(text.slice(pos));
  if (seg.parts.length) out.push(seg);
  return out;
}

/** A segment back as script text: its text parts joined by spaces, with pauses as `[pause:x]` tags unless dropped. */
export function segmentText(seg: Segment, keepPauses = true): string {
  const out: string[] = [];
  for (const p of seg.parts) {
    if ('text' in p) out.push(p.text);
    else if (keepPauses) out.push(`[pause:${p.pause}]`);
  }
  return out.join(' ');
}
