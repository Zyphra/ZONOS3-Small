/** The shelf's Lineage view: clips grouped under the clip they were made from (`sources[0]`). */
import type { ClipMeta } from './store/types';

export interface LineageNode {
  clip: ClipMeta;
  children: LineageNode[];
}

/**
 * Roots are clips with no source or whose first source is missing; children hang under `sources[0]`, newest first.
 * A clip that would close a cycle becomes a root.
 */
export function lineageTree(clips: ClipMeta[]): LineageNode[] {
  const byId = new Map(clips.map((c) => [c.id, c]));
  const kids = new Map<string, ClipMeta[]>();
  const roots: ClipMeta[] = [];
  for (const c of clips) {
    const parent = c.sources[0];
    if (!parent || !byId.has(parent) || parent === c.id) roots.push(c);
    else {
      const list = kids.get(parent);
      if (list) list.push(c);
      else kids.set(parent, [c]);
    }
  }
  const newest = (a: ClipMeta, b: ClipMeta) => b.created - a.created;
  const seen = new Set<string>();
  const build = (c: ClipMeta): LineageNode => {
    seen.add(c.id);
    const children = (kids.get(c.id) ?? []).filter((k) => !seen.has(k.id)).sort(newest).map(build);
    return { clip: c, children };
  };
  const out = roots.sort(newest).map(build);
  // Clips only reachable through a cycle never got visited: show them as roots.
  for (const c of clips.filter((c) => !seen.has(c.id)).sort(newest)) if (!seen.has(c.id)) out.push(build(c));
  return out;
}
