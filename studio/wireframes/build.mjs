#!/usr/bin/env node
// Zonos3 Studio, stage 0: low-fidelity grayscale wireframes of every screen.
//
//   node studio/wireframes/build.mjs
//
// Writes NN-slug.svg for every entry of SCREENS plus index.html (a two-column gallery) next to this
// file, removes SVGs that no longer belong to a screen, and prints layout warnings: text overlapping
// other text on the same layer, text outside the canvas, unplanned truncation and legend overflow.
// Exits 1 when there is any warning.
import { readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = dirname(fileURLToPath(import.meta.url));
const C = { w: '#ffffff', g1: '#f2f2f2', g2: '#e0e0e0', g3: '#bdbdbd', g4: '#888888', g5: '#444444', g6: '#222222' };
const SIZES = new Set([12, 14, 18, 24]);
const LEGEND_H = 120;
const CANVAS = { desktop: { w: 1440, h: 900 }, phone: { w: 390, h: 844 } };
// The Zyphra chevron mark (viewBox 0 0 224 164), drawn as a gray placeholder.
const MARK = [
  'M52 12L48 0L112 29L176 0L172.5 12L132 31.5C119.834 38.4119 115.001 47.0057 112 58C109.023 46.9907 103.919 38.5163 92 31.5L52 12Z',
  'M28 54L24 42L112 82L200 42L196 54L132 84.5C120.163 91.4503 114.998 99.9976 112 111C108.997 100.003 103.724 91.4982 92 84.5L28 54Z',
  'M0 84L112 135L224 84L220 96L132 137.5C121 144 115.007 153.012 112 164C109 153 103 143 92 137.5L4 96L0 84Z',
];

// ── text metrics: DejaVu Sans advance widths (em), the widest common sans-serif ─────────────────
const EM = {
  ' ': 0.318, a: 0.613, b: 0.635, c: 0.55, d: 0.635, e: 0.615, f: 0.352, g: 0.635, h: 0.634, i: 0.278, j: 0.278,
  k: 0.579, l: 0.278, m: 0.974, n: 0.634, o: 0.612, p: 0.635, q: 0.635, r: 0.411, s: 0.521, t: 0.392, u: 0.634,
  v: 0.592, w: 0.818, x: 0.592, y: 0.592, z: 0.525, A: 0.684, B: 0.686, C: 0.698, D: 0.77, E: 0.632, F: 0.575,
  G: 0.775, H: 0.752, I: 0.295, J: 0.295, K: 0.656, L: 0.557, M: 0.863, N: 0.748, O: 0.787, P: 0.603, Q: 0.787,
  R: 0.695, S: 0.635, T: 0.611, U: 0.732, V: 0.684, W: 0.989, X: 0.685, Y: 0.611, Z: 0.685, '.': 0.318,
  ',': 0.318, ':': 0.337, ';': 0.337, "'": 0.275, '"': 0.46, '-': 0.361, '(': 0.39, ')': 0.39, '[': 0.39,
  ']': 0.39, '/': 0.337, '\\': 0.337, '…': 1, '·': 0.318, '?': 0.531, '!': 0.4, _: 0.5, '+': 0.838, '=': 0.838,
  '&': 0.78, '%': 0.95, '#': 0.838, '<': 0.838, '>': 0.838, '*': 0.5, '|': 0.337, '{': 0.636, '}': 0.636,
  '→': 0.838, '↓': 0.838, '↗': 0.838, '▸': 0.6, '▾': 0.6, '▶': 0.77, '■': 0.77, '★': 0.84, '☆': 0.84,
  '⌘': 0.9, '↵': 0.84, '✎': 0.84, '×': 0.838, '✓': 0.84, '⋯': 1, '⋮': 0.5, '●': 0.6, '○': 0.6, '◐': 0.6,
  '’': 0.318, '—': 1, '–': 0.5, '↑': 0.838, 'é': 0.615, 'è': 0.615, 'à': 0.613, 'ç': 0.55, 'ñ': 0.634,
  'í': 0.278, 'á': 0.613, 'ó': 0.612, '¿': 0.531, '✕': 0.838, '⏎': 0.84,
};
for (const d of '0123456789') EM[d] = 0.636;

function measure(s, size = 14, weight = 400) {
  let em = 0;
  for (const ch of String(s)) em += EM[ch] ?? (/[A-Z]/.test(ch) ? 0.7 : 0.62);
  return em * size * (weight >= 700 ? 1.15 : 1);
}

function fit(s, maxW, size, weight) {
  if (measure(s, size, weight) <= maxW) return s;
  let t = s;
  while (t.length > 1 && measure(`${t}…`, size, weight) > maxW) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function wrap(s, maxW, size = 14, weight = 400) {
  const lines = [];
  let cur = '';
  for (const word of String(s).split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${word}` : word;
    if (cur && measure(next, size, weight) > maxW) {
      lines.push(cur);
      cur = word;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  return lines;
}

// ── drawing state and primitives ──────────────────────────────────────────────────────────────
let S;
const r1 = (n) => Math.round(n * 10) / 10;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const push = (s) => S.parts.push(s);

function begin(size) {
  const c = CANVAS[size];
  S = { w: c.w, h: c.h, parts: [], texts: [], layer: 0, seq: 0, marks: {}, legend: [], warn: [], noCheck: 0 };
}

/** Draws fn on a new layer: its text may cover text of other layers (menus, popovers, dialogs). */
function overlay(fn) {
  const prev = S.layer;
  S.layer = ++S.seq;
  fn();
  S.layer = prev;
}

function group(transform, fn) {
  push(`<g transform="${transform}">`);
  fn();
  push('</g>');
}

function rect(x, y, w, h, o = {}) {
  const a = [`x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${o.rx ?? 4}"`, `fill="${o.fill ?? C.w}"`];
  if (o.stroke !== false) a.push(`stroke="${o.stroke ?? C.g5}"`);
  if (o.dashed) a.push('stroke-dasharray="5 4"');
  if (o.opacity != null) a.push(`opacity="${o.opacity}"`);
  push(`<rect ${a.join(' ')}/>`);
}

function line(x1, y1, x2, y2, o = {}) {
  const dash = o.dashed ? ' stroke-dasharray="4 4"' : '';
  push(`<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="${o.stroke ?? C.g5}"${dash}/>`);
}

function circle(cx, cy, r, o = {}) {
  const stroke = o.stroke === false ? '' : ` stroke="${o.stroke ?? C.g5}"`;
  const dash = o.dashed ? ' stroke-dasharray="4 3"' : '';
  push(`<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(r)}" fill="${o.fill ?? C.w}"${stroke}${dash}/>`);
}

function poly(points, o = {}) {
  const pts = points.map(([x, y]) => `${r1(x)},${r1(y)}`).join(' ');
  push(`<polygon points="${pts}" fill="${o.fill ?? C.g6}" stroke="${o.stroke ?? 'none'}"/>`);
}

/** Text at baseline y. o: size, weight, anchor, fill, maxW (truncate), trunc (truncation is intended). */
function text(x, y, str, o = {}) {
  const size = o.size ?? 14;
  const weight = o.weight ?? 400;
  const anchor = o.anchor ?? 'start';
  if (!SIZES.has(size)) throw new Error(`font size ${size} is not in the wireframe vocabulary`);
  let s = String(str);
  if (o.maxW != null) {
    const t = fit(s, o.maxW, size, weight);
    if (t !== s && !o.trunc) S.warn.push(`truncated: "${s}" → "${t}"`);
    s = t;
  }
  const w = measure(s, size, weight);
  const x0 = anchor === 'middle' ? x - w / 2 : anchor === 'end' ? x - w : x;
  if (!o.noCheck && !S.noCheck) S.texts.push({ x0, y0: y - size * 0.76, x1: x0 + w, y1: y + size * 0.22, s, layer: S.layer });
  const a = [`x="${r1(x)}" y="${r1(y)}" font-size="${size}"`];
  if (weight !== 400) a.push(`font-weight="${weight}"`);
  if (anchor !== 'start') a.push(`text-anchor="${anchor}"`);
  a.push(`fill="${o.fill ?? C.g6}"`);
  if (o.italic) a.push('font-style="italic"');
  push(`<text ${a.join(' ')}>${esc(s)}</text>`);
  if (o.strike) rect(x0, y - size * 0.32, w, 1, { rx: 0, fill: C.g5, stroke: false });
  return w;
}

/** Wrapped paragraph; returns the last baseline. */
function para(x, y, w, s, o = {}) {
  const size = o.size ?? 14;
  const lh = o.lh ?? Math.round(size * 1.5);
  const lines = wrap(s, w, size, o.weight ?? 400);
  lines.forEach((ln, i) => {
    text(o.center ? x + w / 2 : x, y + i * lh, ln, { size, fill: o.fill, weight: o.weight, italic: o.italic, anchor: o.center ? 'middle' : 'start' });
  });
  return y + (lines.length - 1) * lh;
}

const vmid = (y, h, size) => y + h / 2 + size * 0.36;

function btnW(label, o = {}) {
  return o.w ?? Math.ceil(measure(label, o.small ? 12 : 14, o.primary ? 700 : 400) + (o.small ? 18 : 28));
}

function button(x, y, label, o = {}) {
  const size = o.small ? 12 : 14;
  const h = o.h ?? (o.small ? 26 : 32);
  const w = btnW(label, o);
  rect(x, y, w, h, { rx: h / 2, fill: o.primary ? C.g6 : (o.fill ?? C.w), stroke: o.ghost ? false : C.g5, dashed: o.dashed });
  text(x + w / 2, vmid(y, h, size), label, {
    size,
    anchor: 'middle',
    weight: o.primary ? 700 : 400,
    fill: o.primary ? C.w : o.disabled ? C.g4 : C.g6,
  });
  return w;
}

const chipW = (label, o = {}) => Math.ceil(measure(label, 12, o.active ? 700 : 400) + 20);
function chip(x, y, label, o = {}) {
  const w = chipW(label, o);
  rect(x, y, w, 24, { rx: 12, fill: o.active ? C.g3 : (o.fill ?? C.g1), stroke: o.stroke ?? C.g4, dashed: o.dashed });
  text(x + w / 2, y + 16, label, { size: 12, anchor: 'middle', weight: o.active ? 700 : 400, fill: o.muted ? C.g4 : C.g6 });
  return w;
}

function badge(x, y, label, o = {}) {
  const w = Math.ceil(measure(label, 12, 700) + 12);
  rect(x, y, w, 20, { rx: 4, fill: o.dark ? C.g5 : C.g2, stroke: o.outline ? C.g5 : false });
  text(x + w / 2, y + 14, label, { size: 12, weight: 700, anchor: 'middle', fill: o.dark ? C.w : C.g6 });
  return w;
}
const badgeW = (label) => Math.ceil(measure(label, 12, 700) + 12);

function input(x, y, w, label, value, o = {}) {
  const h = o.h ?? 32;
  const size = o.size ?? 14;
  if (label) text(x, y - 6, label, { size: 12, fill: C.g5 });
  rect(x, y, w, h, { fill: C.w, dashed: o.dashed });
  if (value) {
    text(x + 12, vmid(y, h, size), value, { size, fill: o.ph ? C.g4 : C.g6, maxW: w - 24 - (o.select ? 16 : 0), trunc: o.trunc });
  }
  if (o.select) text(x + w - 10, vmid(y, h, 14), '▾', { size: 14, anchor: 'end' });
  if (o.error) text(x, y + h + 16, `! ${o.error}`, { size: 12, fill: C.g5 });
}

function textarea(x, y, w, h, label, tokens, o = {}) {
  if (label) text(x, y - 6, label, { size: 12, fill: C.g5 });
  rect(x, y, w, h, { fill: C.w });
  if (typeof tokens === 'string') para(x + 12, y + 24, w - 24, tokens, { size: o.size ?? 14, fill: o.ph ? C.g4 : C.g6 });
  else if (tokens) flow(x + 12, y + 24, w - 24, tokens, { size: o.size ?? 14, lh: o.lh });
}

function toggle(x, y, label, on, o = {}) {
  rect(x, y, 32, 18, { rx: 9, fill: on ? C.g6 : C.g3, stroke: false });
  circle(on ? x + 23 : x + 9, y + 9, 7, { fill: C.w, stroke: false });
  const size = o.size ?? 14;
  const lw = label ? text(x + 40, y + 9 + size * 0.36, label, { size, fill: o.disabled ? C.g4 : C.g6, maxW: o.maxW }) : 0;
  return 40 + lw;
}

function checkbox(x, y, label, on) {
  rect(x, y, 18, 18, { rx: 3, fill: on ? C.g6 : C.w });
  if (on) text(x + 9, y + 14, '✓', { size: 14, anchor: 'middle', fill: C.w, noCheck: true });
  return 26 + text(x + 26, y + 14, label, { size: 14 });
}

function seg(x, y, items, active, o = {}) {
  const size = o.size ?? 12;
  const h = o.h ?? 28;
  const ws = items.map((s) => Math.ceil(measure(s, size, 700) + (o.pad ?? 20)));
  const W = ws.reduce((a, b) => a + b, 0) + 4;
  rect(x, y, W, h, { rx: h / 2, fill: C.g2, stroke: false });
  let cx = x + 2;
  items.forEach((s, i) => {
    if (i === active) rect(cx, y + 2, ws[i], h - 4, { rx: (h - 4) / 2, fill: C.w, stroke: C.g5 });
    text(cx + ws[i] / 2, vmid(y, h, size), s, { size, anchor: 'middle', weight: i === active ? 700 : 400, fill: i === active ? C.g6 : C.g5 });
    cx += ws[i];
  });
  return W;
}
const segW = (items, o = {}) => items.reduce((a, s) => a + Math.ceil(measure(s, o.size ?? 12, 700) + (o.pad ?? 20)), 4);

function slider(x, y, w, label, frac, value, o = {}) {
  if (label) text(x, y, label, { size: 12, fill: C.g5 });
  if (value) text(x + w, y, value, { size: 12, anchor: 'end' });
  const ty = y + 14;
  rect(x, ty - 2, w, 4, { rx: 2, fill: C.g3, stroke: false });
  rect(x, ty - 2, w * frac, 4, { rx: 2, fill: C.g6, stroke: false });
  if (o.tick != null) rect(x + w * o.tick - 0.5, ty - 7, 1, 14, { rx: 0, fill: C.g4, stroke: false });
  circle(x + w * frac, ty, 7, { fill: C.w });
}

function icon(x, y, letters, o = {}) {
  circle(x + 10, y + 10, 10, { fill: o.fill ?? C.w, stroke: o.stroke ?? C.g5, dashed: o.dashed });
  text(x + 10, y + 14, letters, { size: 12, anchor: 'middle', weight: 700, fill: o.ink ?? C.g6, noCheck: true });
}

function wave(x, y, w, h, seed = 1, o = {}) {
  let s = (seed * 9301 + 49297) % 233280;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const n = Math.max(8, Math.floor(w / 3));
  const mid = y + h / 2;
  let env = 0.5;
  const pts = [];
  for (let i = 0; i <= n; i++) {
    env = 0.75 * env + 0.25 * rnd();
    const a = (0.12 + 0.88 * env * (0.4 + 0.6 * rnd())) * (h / 2) * (o.amp ?? 1);
    pts.push(`${r1(x + (i * w) / n)},${r1(mid + (i % 2 ? a : -a))}`);
  }
  push(`<polyline points="${pts.join(' ')}" fill="none" stroke="${o.stroke ?? C.g5}"${o.dashed ? ' stroke-dasharray="3 3"' : ''}/>`);
}

function playhead(x, y, h) {
  rect(x - 1, y, 2, h, { rx: 0, fill: C.g6, stroke: false });
}

function region(x, y, w, h) {
  rect(x, y, w, h, { rx: 0, fill: C.g3, stroke: C.g5, opacity: 0.55 });
  rect(x - 3, y + h / 2 - 10, 6, 20, { rx: 2, fill: C.g6, stroke: false });
  rect(x + w - 3, y + h / 2 - 10, 6, 20, { rx: 2, fill: C.g6, stroke: false });
}

function marker(x, y, n) {
  circle(x + 9, y + 9, 9, { fill: C.g4, stroke: false });
  text(x + 9, y + 13.5, String(n), { size: 12, weight: 700, anchor: 'middle', fill: C.w, noCheck: true });
}

function panel(x, y, w, h, o = {}) {
  rect(x + 3, y + 5, w, h, { rx: o.rx ?? 8, fill: C.g3, stroke: false });
  rect(x, y, w, h, { rx: o.rx ?? 8, fill: o.fill ?? C.w });
}

const backdrop = (h = S.h) => rect(0, 0, S.w, h, { rx: 0, fill: C.g6, opacity: 0.35, stroke: false });
const dim = (x, y, w, h) => rect(x, y, w, h, { rx: 0, fill: C.w, opacity: 0.7, stroke: false });

function cursor(x, y) {
  poly([[x, y], [x, y + 18], [x + 5, y + 13], [x + 9, y + 21], [x + 12, y + 19], [x + 8, y + 12], [x + 14, y + 12]], { fill: C.g6, stroke: C.w });
}

function dropTarget(x, y, w, h, label) {
  rect(x - 4, y - 4, w + 8, h + 8, { rx: 8, fill: 'none', dashed: true });
  overlay(() => {
    const lw = Math.ceil(measure(label, 12, 700) + 16);
    rect(x + w - lw, y - 16, lw, 22, { rx: 4, fill: C.g5, stroke: false });
    text(x + w - lw / 2, y - 1, label, { size: 12, weight: 700, anchor: 'middle', fill: C.w });
  });
}

function hatch(x, y, w, h, density) {
  const id = `h${density}`;
  push(
    `<defs><pattern id="${id}" width="${density}" height="${density}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
      `<line x1="0" y1="0" x2="0" y2="${density}" stroke="${C.g5}"/></pattern></defs>`,
  );
  push(`<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" fill="url(#${id})"/>`);
}

function logo(x, y, w) {
  group(`translate(${r1(x)} ${r1(y)}) scale(${r1((w / 224) * 1000) / 1000})`, () => {
    for (const d of MARK) push(`<path d="${d}" fill="${C.g6}"/>`);
  });
}

/** Small buttons or chips laid out left to right, wrapping at maxW. Returns the height used. */
function wrapRow(x, y, maxW, labels, o = {}) {
  const h = o.chips ? 24 : 26;
  const gap = o.gap ?? 6;
  let cx = x;
  let cy = y;
  for (const l of labels) {
    const lw = o.chips ? chipW(l, { active: o.active === l }) : btnW(l, { small: true });
    if (cx > x && cx + lw > x + maxW) {
      cx = x;
      cy += h + gap;
    }
    if (o.chips) chip(cx, cy, l, { active: o.active === l });
    else button(cx, cy, l, { small: true });
    cx += lw + gap;
  }
  return cy + h - y;
}

/**
 * Inline flow of words and inline objects, wrapping at w. Tokens: a string (plain words) or
 * {k, s}: pill ([tag] pill), bad (invalid tag, wavy underline), sel (selected), gen (generated,
 * pending), del (struck), ins (inserted), sub (struck s with `heard` above), chip (speaker chip),
 * gap (pause chip), muted, caret, mark (records the position as S.marks[id]), br (line break).
 * Returns the last baseline.
 */
function flow(x, y, w, tokens, o = {}) {
  const size = o.size ?? 14;
  const lh = o.lh ?? Math.round(size * 1.75);
  const sp = measure(' ', size);
  let cx = x;
  let cy = y;
  const widthOf = (k, s, t) => {
    if (k === 'pill' || k === 'bad') return measure(s, 12) + 14;
    if (k === 'chip') return measure(`${s} ✎`, 12, 700) + 16;
    if (k === 'gap') return measure(s, 12) + 16;
    if (k === 'caret') return 2;
    if (k === 'sub') return Math.max(measure(s, size), measure(t.heard, 12, 700));
    return measure(s, size);
  };
  for (const tk of tokens) {
    const t = typeof tk === 'string' ? { k: 'w', s: tk } : tk;
    if (t.k === 'mark') {
      S.marks[t.id] = { x: cx, y: cy };
      continue;
    }
    if (t.k === 'br') {
      cx = x;
      cy += lh + (t.extra ?? 0);
      continue;
    }
    const splittable = ['w', 'sel', 'gen', 'del', 'ins', 'muted'].includes(t.k);
    const pieces = splittable ? t.s.split(/ +/).filter(Boolean) : [t.s ?? ''];
    pieces.forEach((p, pi) => {
      const pw = widthOf(t.k, p, t);
      if (t.k === 'caret' && t.tight) cx -= sp;
      if (cx > x && cx + pw > x + w) {
        cx = x;
        cy += lh;
      }
      const last = pi === pieces.length - 1;
      switch (t.k) {
        case 'pill':
        case 'bad':
          rect(cx, cy - 13, pw, 18, { rx: 9, fill: t.k === 'bad' ? C.w : C.g2, stroke: C.g4 });
          text(cx + 7, cy, p, { size: 12 });
          if (t.k === 'bad') {
            let d = `M${r1(cx)} ${r1(cy + 8)}`;
            for (let i = 0; i < pw; i += 4) d += ` l2 ${i % 8 === 0 ? 2 : -2} l2 ${i % 8 === 0 ? -2 : 2}`;
            push(`<path d="${d}" fill="none" stroke="${C.g5}"/>`);
          }
          break;
        case 'chip':
          rect(cx, cy - 15, pw, 22, { rx: 11, fill: C.g2, stroke: C.g4 });
          text(cx + 8, cy, `${p} ✎`, { size: 12, weight: 700 });
          break;
        case 'gap':
          rect(cx, cy - 14, pw, 20, { rx: 10, fill: C.w, stroke: C.g4, dashed: true });
          text(cx + 8, cy, p, { size: 12 });
          break;
        case 'caret':
          rect(cx, cy - size, 2, size + 4, { rx: 0, fill: C.g6, stroke: false });
          break;
        case 'sub':
          text(cx, cy - size - 1, t.heard, { size: 12, weight: 700 });
          text(cx, cy, p, { size, fill: C.g4, strike: true });
          break;
        case 'del':
          text(cx, cy, p, { size, fill: C.g4, strike: true });
          break;
        case 'ins':
          text(cx, cy, p, { size, italic: true });
          break;
        case 'sel':
          rect(cx - 1, cy - size, pw + (last ? 2 : sp + 1), size + 6, { rx: 0, fill: C.g3, stroke: false });
          text(cx, cy, p, { size });
          break;
        case 'gen':
          rect(cx - 1, cy - size, pw + (last ? 2 : sp + 1), size + 6, { rx: 0, fill: C.g2, stroke: false });
          line(cx, cy + 4, cx + pw + (last ? 0 : sp), cy + 4, { dashed: true });
          text(cx, cy, p, { size });
          break;
        case 'muted':
          text(cx, cy, p, { size, fill: C.g4 });
          break;
        default:
          text(cx, cy, p, { size });
      }
      cx += pw + (t.k === 'caret' ? 0 : sp);
    });
  }
  return cy;
}

function legend(items) {
  S.legend = items;
}

function renderLegend() {
  const y0 = S.h;
  push(`<rect x="0" y="${y0}" width="${S.w}" height="${LEGEND_H}" fill="${C.g1}"/>`);
  push(`<line x1="0" y1="${y0}" x2="${S.w}" y2="${y0}" stroke="${C.g5}"/>`);
  const cols = S.w > 600 ? 2 : 1;
  const colW = (S.w - 32 - (cols - 1) * 24) / cols;
  const lh = 19;
  const rows = Math.floor((LEGEND_H - 12) / lh);
  let col = 0;
  let row = 0;
  S.noCheck++;
  S.legend.forEach((note, i) => {
    const lines = wrap(note, colW - 26, 12);
    if (row + lines.length > rows) {
      col++;
      row = 0;
    }
    if (col >= cols) {
      S.warn.push(`legend overflow at note ${i + 1}`);
      return;
    }
    const x = 16 + col * (colW + 24);
    const y = y0 + 22 + row * lh;
    marker(x, y - 13, i + 1);
    lines.forEach((ln, j) => text(x + 26, y + j * lh, ln, { size: 12 }));
    row += lines.length;
  });
  S.noCheck--;
}

function checkLayout() {
  const T = S.texts;
  for (const t of T) {
    if (t.x0 < 0 || t.x1 > S.w || t.y0 < 0 || t.y1 > S.h) S.warn.push(`outside canvas: "${t.s}"`);
  }
  for (let i = 0; i < T.length; i++) {
    for (let j = i + 1; j < T.length; j++) {
      const a = T[i];
      const b = T[j];
      if (a.layer !== b.layer) continue;
      const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ox > 1 && oy > 1) S.warn.push(`overlap: "${a.s}" × "${b.s}"`);
    }
  }
}

// ── shared content ────────────────────────────────────────────────────────────────────────────
const WS = {
  Speak: ['Speak', 'Turn text into speech in any voice. Clone from a clip, describe a style, mark pauses.'],
  Dialogue: ['Dialogue', 'Cast voices, write lines, render a conversation one line at a time.'],
  Converse: ['Converse', 'Talk with the model hands-free. Interrupt it any time.'],
  Interpreter: ['Converse', 'Two people, two languages, each heard in their own voice.'],
  Listen: ['Listen', 'Transcribe, translate, describe, or ask about any recording.'],
  Sound: ['Sound', 'Generate sound from a description, or continue any clip.'],
  Text: ['Text', 'Write on from a passage, then hear it read aloud.'],
  Voices: ['Voices', 'Voices saved on the server. 5–30 s of clean speech makes a good voice.'],
  Settings: ['Settings', 'Theme, behavior, storage on this device, and the server this studio talks to.'],
};
const NAV = ['Speak', 'Dialogue', 'Converse', 'Listen', 'Sound', 'Text', 'Voices'];
const NAV_ICON = { Speak: 'Sp', Dialogue: 'Dg', Converse: 'Cv', Listen: 'Ls', Sound: 'Sn', Text: 'Tx', Voices: 'Vo' };
const KIND = {
  speech: ['Sp', 'Speech'],
  sound: ['Sn', 'Sound'],
  upload: ['Up', 'Upload'],
  recording: ['Rc', 'Recording'],
  dialogue: ['Dg', 'Dialogue'],
  turn: ['Tn', 'Turn'],
  stitch: ['St', 'Stitch'],
  continuation: ['Ct', 'Continuation'],
};
const CLIPS = [
  { name: "Okay, here's the plan… · French", kind: 'speech', dur: '6.8 s', ago: '2 min ago', seed: 3 },
  { name: "Okay, here's the plan…", kind: 'speech', dur: '6.2 s', ago: '5 min ago', seed: 4 },
  { name: 'Rain on a tin roof', kind: 'sound', dur: '8.0 s', ago: '12 min ago', seed: 5 },
  { name: 'Team sync', kind: 'upload', dur: '4:12', ago: '1 h ago', seed: 6 },
  { name: 'Hello, can you hear me?', kind: 'recording', dur: '2.1 s', ago: 'yesterday', seed: 7 },
];
const SCRIPT_TOKENS = ["Okay, here's the plan: we leave at seven.", { k: 'pill', s: '[pause:0.5]' }, "I know, I know. But we'll grab coffee on the way."];
const INSTR = 'A warm, unhurried narrator';
const CLIP_INSTR = ['Transcribe', 'Translate…', 'Describe', 'Ask…', 'Speak translation in this voice…', 'Continue…', 'Sound like this', 'Match delivery', 'Use as voice', 'Make voice…', 'Re-speak'];
const TEXT_INSTR = ['Speak', 'Speak in voice…', 'Speak in the original voice', 'Open in Speak', 'Use as sound prompt', 'Write on', 'Send to Dialogue', 'Copy'];
const DIRECTOR = ['Warmer', 'Slower', 'Faster', 'More energy', 'Calmer', 'Whisper', '+ Note'];
const THEN = {
  speech: ['Speak translation in this voice…', 'Continue…', 'Make voice…', 'Transcribe'],
  sound: ['Continue…', 'Describe', 'More like this'],
  media: ['Transcribe', 'Translate…', 'Make voice…', 'Describe'],
  transcript: ['Re-speak', 'Speak in voice…', 'Send to Dialogue', 'Copy'],
  translation: ['Speak in the original voice', 'Speak in voice…', 'Copy'],
  caption: ['Use as sound prompt', 'Copy'],
  answer: ['Speak', 'Copy'],
};
const TRANSCRIPT = [
  { k: 'chip', s: 'Ana' },
  "Hi everyone, thanks for joining. Let's start with the launch timeline.",
  { k: 'gap', s: '0.5 s' },
  'We moved it to Thursday.',
  { k: 'br', extra: 8 },
  { k: 'chip', s: 'Speaker 2' },
  { k: 'mark', id: 'sel' },
  { k: 'sel', s: 'Thursday works for me.' },
  'Ana, can you update the release notes?',
  { k: 'br', extra: 8 },
  { k: 'chip', s: 'Ana' },
  "Sure, I'll do it today. The notes go out with the build.",
];

// ── frames ────────────────────────────────────────────────────────────────────────────────────
function rail(active, o = {}) {
  rect(0, 0, 76, 900, { rx: 0, fill: C.g1, stroke: false });
  line(76, 0, 76, 900);
  logo(24, 14, 28);
  text(38, 50, 'Zonos3', { size: 12, weight: 700, anchor: 'middle' });
  const item = (name, ic, y) => {
    if (name === active) {
      rect(6, y, 64, 54, { rx: 12, fill: C.g2, stroke: false });
      rect(0, y + 8, 3, 38, { rx: 0, fill: C.g6, stroke: false });
    }
    icon(28, y + 6, ic, { fill: name === active ? C.w : C.g1 });
    text(38, y + 44, name, { size: 12, anchor: 'middle', weight: name === active ? 700 : 400 });
  };
  NAV.forEach((n, i) => item(n, NAV_ICON[n], 68 + i * 60));
  [['Activity', 'Ac'], ['Theme', 'Th'], ['Settings', 'St']].forEach(([n, ic], i) => item(n, ic, 640 + i * 60));
  if (o.activity) {
    circle(50, 646, 8, { fill: C.g6, stroke: false });
    text(50, 650, String(o.activity), { size: 12, weight: 700, anchor: 'middle', fill: C.w, noCheck: true });
  }
  circle(38, 834, 5, { fill: C.g6, stroke: false });
  text(38, 858, 'Ready', { size: 12, anchor: 'middle' });
}

function clipCard(x, y, w, c, o = {}) {
  const [ic, kind] = KIND[c.kind];
  rect(x, y, w, 92, { fill: o.fill ?? C.w, dashed: o.dashed });
  icon(x + 10, y + 10, ic);
  text(x + 38, y + 25, c.name, { size: 14, maxW: w - 76, trunc: true });
  text(x + w - 12, y + 25, '⋯', { size: 14, anchor: 'end', weight: 700 });
  text(x + 38, y + 43, `${kind} · ${c.dur} · ${c.ago}`, { size: 12, fill: C.g5, maxW: w - 50, trunc: true });
  icon(x + 10, y + 58, '▶');
  wave(x + 38, y + 52, w - 50, 32, c.seed);
}

function shelfChips(x, y, w) {
  return wrapRow(x, y, w, ['All', 'Speech', 'Recordings', 'Uploads', 'Sounds', 'Conversations'], { chips: true, active: 'All' });
}

function shelf(o = {}) {
  const x = 1100;
  const w = 340;
  rect(x, 0, w, 900, { rx: 0, fill: C.g1, stroke: false });
  line(x, 0, x, 900);
  text(x + 16, 36, 'Shelf', { size: 18 });
  text(x + w - 16, 36, '\\ hides', { size: 12, anchor: 'end', fill: C.g4 });
  input(x + 16, 52, w - 32, null, 'Search clips, transcripts, prompts', { ph: true, size: 12 });
  seg(x + 16, 96, ['Recent', 'Lineage'], o.lineage ? 1 : 0);
  if (o.lineage) return lineageTree(x + 16, 140, w - 32);
  shelfChips(x + 16, 134, w - 32);
  CLIPS.forEach((c, i) => {
    const y = 196 + i * 100;
    if (o.dragging === i) clipCard(x + 16, y, w - 32, c, { dashed: true, fill: C.g1 });
    else clipCard(x + 16, y, w - 32, c);
  });
}

function transport(x0, x1, o = {}) {
  const y = 844;
  rect(x0, y, x1 - x0, 56, { rx: 0, fill: C.g1, stroke: false });
  line(x0, y, x1, y);
  icon(x0 + 16, y + 18, '▶');
  icon(x0 + 44, y + 18, '■');
  text(x0 + 80, y + 33, o.name ?? CLIPS[0].name, { size: 14, maxW: 230 });
  const wx = x0 + 330;
  const ww = x1 - 176 - wx;
  wave(wx, y + 12, ww, 32, 11);
  playhead(wx + ww * 0.3, y + 8, 40);
  text(x1 - 76, y + 33, '0:02 / 0:06', { size: 12, anchor: 'end' });
  icon(x1 - 66, y + 18, '↓');
  icon(x1 - 38, y + 18, '↗');
}

/** Desktop shell. Returns the content box. */
function frameDesktop(active, o = {}) {
  const shelfOn = o.shelf !== false;
  rail(active, o);
  const x1 = shelfOn ? 1100 : 1440;
  const [title, desc] = o.header ?? WS[active];
  text(108, 52, title, { size: 24 });
  text(108, 78, desc, { size: 14, fill: C.g5, maxW: x1 - 140 - (o.headerRight ?? 0) });
  transport(76, x1, o.transport ?? {});
  if (shelfOn) shelf(o.shelfOpts ?? {});
  return { x0: 108, x1: x1 - 32 };
}

const TABS = [['Speak', 'Sp'], ['Converse', 'Cv'], ['Listen', 'Ls'], ['Shelf', 'Sh'], ['More', '⋯']];
function framePhone(tab, o = {}) {
  rect(0, 0, 390, 56, { rx: 0, fill: C.g1, stroke: false });
  line(0, 56, 390, 56);
  logo(16, 20, 22);
  text(48, 35, o.title ?? tab, { size: 18 });
  if (!o.noStatus) {
    circle(326, 29, 5, { fill: C.g6, stroke: false });
    text(338, 33, 'Ready', { size: 12 });
  }
  rect(0, 740, 390, 48, { rx: 0, fill: C.g1, stroke: false });
  line(0, 740, 390, 740);
  icon(12, 754, '▶');
  text(42, 768, o.playing ?? CLIPS[0].name, { size: 12, maxW: 300 });
  rect(42, 776, 320, 2, { rx: 0, fill: C.g3, stroke: false });
  rect(42, 776, 96, 2, { rx: 0, fill: C.g6, stroke: false });
  rect(0, 788, 390, 56, { rx: 0, fill: C.g1, stroke: false });
  line(0, 788, 390, 788);
  TABS.forEach(([name, ic], i) => {
    const cx = 39 + i * 78;
    if (name === tab) rect(cx - 24, 792, 48, 28, { rx: 14, fill: C.g2, stroke: false });
    icon(cx - 10, 796, ic, { fill: name === tab ? C.w : C.g1 });
    text(cx, 836, name, { size: 12, anchor: 'middle', weight: name === tab ? 700 : 400 });
  });
}

// ── composite pieces ──────────────────────────────────────────────────────────────────────────
function voiceButton(x, y, w, name, meta, o = {}) {
  rect(x, y, w, o.h ?? 32);
  const cy = y + (o.h ?? 32) / 2;
  circle(x + 16, cy, 5, { fill: C.g4, stroke: false });
  const nw = text(x + 28, cy + 5, name, { size: 14, weight: 700 });
  if (meta) text(x + 36 + nw, cy + 5, meta, { size: 12, fill: C.g5 });
  text(x + w - 10, cy + 5, '▾', { size: 14, anchor: 'end' });
}

function speakEditor(x, w, st = {}) {
  text(x, 124, 'Script', { size: 12, fill: C.g5 });
  rect(x, 132, w, 200);
  if (st.tokens) flow(x + 14, 160, w - 28, st.tokens, { size: 14, lh: 26 });
  else text(x + 14, 160, 'Type what to say. Type [ for pauses and speakers.', { size: 14, fill: C.g4 });
  text(x + w - 12, 322, `${st.count ?? 0} / 4096`, { size: 12, anchor: 'end', fill: C.g5 });
}

function speakControls(x, w, st = {}) {
  text(x, 362, 'Voice', { size: 12, fill: C.g5 });
  voiceButton(x, 370, 300, st.voice ?? 'Harper', st.voiceMeta ?? 'EN · F');
  input(x, 428, w - 152, 'Instructions', st.instructions ?? 'Describe a voice or delivery, e.g. a calm, low narrator', {
    ph: !st.instructions,
    size: st.instructions ? 14 : 12,
  });
  button(x + w - 140, 428, 'Match delivery…', { w: 140 });
  let cx = x;
  cx += toggle(cx, 489, 'Pause marks', !!st.pauses) + 24;
  cx += text(cx, 503, 'Variations', { size: 14 }) + 8;
  cx += seg(cx, 484, ['1', '2', '3', '4'], (st.variations ?? 1) - 1) + 24;
  toggle(cx, 489, 'Best of N', !!st.bestOfN, { disabled: (st.variations ?? 1) === 1 });
  text(x, 555, 'Variation', { size: 14 });
  const sx = x + 76;
  seg(sx, 536, ['Steady', 'Balanced', 'Adventurous'], 1);
  text(sx, 582, 'server default · T 0.75 · p 0.69', { size: 12, fill: C.g5 });
  cx = x;
  cx += button(cx, 604, 'Generate ⌘↵', { primary: true }) + 10;
  cx += button(cx, 604, 'Delivery grid') + 10;
  button(cx, 604, 'Edit by sentence');
  text(x, 670, '▸ Advanced: temperature, top-p, top-k, repetition, seed, max length', { size: 14, fill: C.g5, maxW: w });
}

function takesEmpty(x, w) {
  text(x, 124, 'Takes', { size: 18 });
  text(x + w / 2, 300, 'No takes yet', { size: 18, anchor: 'middle' });
  para(x + 20, 328, w - 40, 'Write a script and press Generate. Takes land here, newest first, and on the shelf.', {
    size: 14,
    fill: C.g5,
    center: true,
  });
}

function thenStrip(x, y, w, labels) {
  text(x, y + 17, 'Then…', { size: 12, weight: 700, fill: C.g5 });
  return wrapRow(x + 50, y, w - 50, labels);
}

function directorRow(x, y, w) {
  text(x, y + 16, 'Direct', { size: 12, weight: 700, fill: C.g5 });
  return wrapRow(x + 50, y, w - 50, DIRECTOR, { chips: true });
}

/** Take card; returns its height. */
function takeCard(x, y, w, t) {
  const start = S.parts.length;
  text(x + 12, y + 27, t.label, { size: 14, weight: 700 });
  const lw = measure(t.label, 14, 700);
  icon(x + 20 + lw, y + 12, '▶');
  const wx = x + 48 + lw;
  const rightW = badgeW(t.wer) + 40;
  wave(wx, y + 8, w - (wx - x) - rightW, 28, t.seed);
  if (t.playing) playhead(wx + 40, y + 6, 32);
  badge(x + w - rightW + 6, y + 12, t.wer);
  text(x + w - 12, y + 29, t.star ? '★' : '☆', { size: 18, anchor: 'end' });
  let cy = y + 36;
  if (!t.compact) {
    text(x + 12, y + 52, `${t.dur} · TTFA ${t.ttfa} · seed ${t.seed}`, { size: 12, fill: C.g5 });
    if (t.kept) text(x + w - 12, y + 52, 'Kept by Best of N', { size: 12, weight: 700, anchor: 'end' });
    const by = t.diff ? y + 86 : y + 72;
    text(x + 12, by, 'Heard as', { size: 12, weight: 700, fill: C.g5 });
    if (typeof t.heard === 'string') {
      text(x + 80, by, t.heard, { size: 12, maxW: w - 92, trunc: true });
      cy = by + 10;
    } else cy = flow(x + 80, by, w - 92, t.heard, { size: 12, lh: t.diff ? 30 : 18 }) + 10;
    if (t.expanded) {
      cy += 8;
      cy += wrapRow(x + 12, cy, w - 24, ['Download', 'Save as voice', 'Open clip', 'Again with this seed']) + 10;
      cy += directorRow(x + 12, cy, w - 24) + 10;
      cy += thenStrip(x + 12, cy, w - 24, THEN.speech) + 4;
    }
  }
  const h = cy - y + (t.compact ? 4 : 8);
  const saved = S.parts;
  S.parts = [];
  rect(x, y, w, h, { fill: C.w, stroke: t.star ? C.g6 : C.g5 });
  if (t.star) rect(x + 1, y + 1, w - 2, h - 2, { fill: 'none', stroke: C.g6 });
  saved.splice(start, 0, ...S.parts);
  S.parts = saved;
  return h;
}

function genHeader(x, y, w, s) {
  text(x, y, s, { size: 12, fill: C.g5, maxW: w });
}

function lineageRow(x, y, w, depth, kind, label, o = {}) {
  const ix = x + depth * 16;
  if (o.toggle) text(ix, y + 19, o.toggle, { size: 14, fill: C.g5 });
  if (o.note) {
    icon(ix + 16, y + 2, kind, { fill: C.g1, dashed: true });
    text(ix + 42, y + 17, label, { size: 12, fill: C.g5, maxW: w - (ix - x) - 42, trunc: true });
    return 26;
  }
  icon(ix + 16, y + 6, kind);
  text(ix + 42, y + 21, label, { size: 14, maxW: w - (ix - x) - 42 - 48, trunc: true });
  if (o.meta) text(x + w, y + 21, o.meta, { size: 12, anchor: 'end', fill: C.g5 });
  return 34;
}

function lineageTree(x, y, w) {
  let cy = y;
  const row = (...a) => {
    cy += lineageRow(x, cy, w, ...a);
  };
  text(x, cy + 14, 'Today', { size: 12, weight: 700, fill: C.g5 });
  cy += 22;
  row(0, 'Sp', "Okay, here's the plan…", { toggle: '▾', meta: '6.2 s' });
  row(1, 'Tr', "translation · D'accord, voici le plan : on part à sept heures.", { note: true });
  row(1, 'Sp', "Okay, here's the plan… · French", { meta: '6.8 s' });
  row(0, 'Up', 'Team sync', { toggle: '▾', meta: '4:12' });
  row(1, 'Tx', "transcript · Hi everyone, thanks for joining. Let's start with…", { note: true });
  row(1, 'Su', 'summary · The team moves the launch to Thursday; Ana…', { note: true });
  row(0, 'Sn', 'Rain on a tin roof', { meta: '8.0 s' });
  cy += 8;
  text(x, cy + 14, 'Earlier', { size: 12, weight: 700, fill: C.g5 });
  cy += 22;
  row(0, 'Rc', 'Hello, can you hear me?', { toggle: '▸', meta: '1 derived' });
  row(0, 'Up', 'Interview, take 3', { toggle: '▸', meta: '3 derived' });
  return cy;
}

function menu(x, y, w, items) {
  let h = 8;
  for (const it of items) h += it === '-' ? 9 : it.header ? 24 : 28;
  h += 4;
  panel(x, y, w, h);
  let cy = y + 6;
  for (const raw of items) {
    if (raw === '-') {
      line(x + 8, cy + 4, x + w - 8, cy + 4, { stroke: C.g3 });
      cy += 9;
      continue;
    }
    const it = typeof raw === 'string' ? { label: raw } : raw;
    if (it.header) {
      text(x + 12, cy + 17, it.header, { size: 12, weight: 700, fill: C.g5, maxW: w - 24 });
      cy += 24;
      continue;
    }
    if (it.active) rect(x + 4, cy, w - 8, 28, { fill: C.g2, stroke: false });
    text(x + 12, cy + 19, it.label, { size: 14, fill: it.muted ? C.g4 : C.g6, maxW: w - 24 - (it.hint ? measure(it.hint, 12) + 8 : 0) });
    if (it.hint) text(x + w - 12, cy + 19, it.hint, { size: 12, anchor: 'end', fill: C.g5 });
    cy += 28;
  }
  return h;
}

function toast(cx, y, msg, action) {
  overlay(() => {
    const aw = action ? btnW(action, { small: true }) + 12 : 0;
    const w = measure(msg, 14) + 32 + aw;
    panel(cx - w / 2, y, w, 40, { rx: 20, fill: C.g6 });
    text(cx - w / 2 + 16, y + 25, msg, { size: 14, fill: C.w });
    if (action) button(cx + w / 2 - aw - 6, y + 7, action, { small: true });
  });
}

function tabsBar(x, y, w, items, active) {
  let cx = x;
  line(x, y + 12, x + w, y + 12, { stroke: C.g3 });
  items.forEach((s, i) => {
    const tw = text(cx, y, s, { size: 14, weight: i === active ? 700 : 400, fill: i === active ? C.g6 : C.g5 });
    if (i === active) rect(cx, y + 10, tw, 3, { rx: 0, fill: C.g6, stroke: false });
    cx += tw + 28;
  });
}

// ── screens ───────────────────────────────────────────────────────────────────────────────────
const SCREENS = [];
const screen = (file, title, size, draw) => SCREENS.push({ file, title, size, draw });

screen('01-speak-empty', 'Speak: empty', 'desktop', () => {
  frameDesktop('Speak');
  speakEditor(108, 560, {});
  speakControls(108, 560, {});
  takesEmpty(692, 376);
  marker(672, 132, 1);
  marker(84, 372, 2);
  marker(84, 540, 3);
  marker(84, 611, 4);
  marker(1046, 110, 5);
  marker(1170, 22, 6);
  marker(300, 820, 7);
  marker(54, 66, 8);
  legend([
    'Script editor: type [ for pause and speaker tags, which render as pills. Counter n / 4096.',
    'Controls in order: Voice, Instructions + Match delivery…, Pause marks, Variations, Best of N.',
    'Variation: Steady | Balanced | Adventurous. The caption shows the values it sends.',
    'Generate (⌘↵) is the one primary. Delivery grid, Edit by sentence. Advanced stays collapsed.',
    'Takes column (40%): empty state until the first generation; generations newest first.',
    'Clip shelf, open at ≥1280 px, \\ toggles it: search, Recent | Lineage, filter chips, newest first.',
    'Transport: now playing, play/stop, seek, time, download, open clip. One audible source at a time.',
    'Nav rail: active item is a pill plus a left bar. Activity, Theme, Settings, status at the bottom.',
  ]);
});

screen('02-speak-takes', 'Speak: takes, Heard as, director’s notes', 'desktop', () => {
  frameDesktop('Speak', { shelf: false });
  speakEditor(108, 700, { tokens: SCRIPT_TOKENS, count: 103 });
  speakControls(108, 700, { instructions: INSTR, pauses: true, variations: 3, bestOfN: true });
  const x = 832;
  const w = 476;
  text(x, 124, 'Takes', { size: 18 });
  genHeader(x, 146, w, `Harper · '${INSTR}' · Balanced · seeds 4127, 9981, 305`);
  let y = 156;
  y += takeCard(x, y, w, {
    label: 'A', wer: 'WER 10.5%', dur: '6.0 s', ttfa: '0.13 s', seed: 4127,
    heard: ["Okay, here's the plan: we leave at seven.", { k: 'del', s: 'I know,' }, "I know. But we'll grab coffee on the way."],
  }) + 8;
  const bY = y;
  y += takeCard(x, y, w, {
    label: 'B', wer: 'WER 5.3%', dur: '6.4 s', ttfa: '0.14 s', seed: 9981, diff: true,
    heard: ["Okay, here's the plan: we leave at", { k: 'sub', s: 'seven.', heard: 'eleven' }, "I know, I know. But we'll grab coffee on the way."],
  }) + 8;
  const cY = y;
  const cH = takeCard(x, y, w, {
    label: 'C', wer: 'WER 0.0%', dur: '6.2 s', ttfa: '0.12 s', seed: 305, star: true, kept: true, expanded: true, playing: true,
    heard: "Okay, here's the plan: we leave at seven. I know, I know. But we'll grab coffee on the way.",
  });
  y += cH + 8;
  const bx = x + 20;
  const top = y;
  chip(bx, y, 'Slower', { active: true });
  text(bx + 70, y + 16, "from C · instructions + 'Speak more slowly.'", { size: 12, fill: C.g5 });
  line(x + 8, cY + cH, x + 8, top + 12);
  line(x + 8, top + 12, bx, top + 12);
  y += 30;
  for (const [label, wer, seed] of [['A', 'WER 0.0%', 812], ['B', 'WER 5.3%', 77], ['C · Wildcard', 'WER 0.0%', 2290]]) {
    line(x + 8, y - 6, x + 8, y + 22);
    line(x + 8, y + 22, bx, y + 22);
    y += takeCard(bx, y, w - 20, { label, wer, seed, compact: true }) + 4;
  }
  marker(x + w + 6, cY + 42, 1);
  marker(x - 22, bY + 70, 2);
  marker(x - 22, cY + 150, 3);
  marker(x - 22, top + 2, 4);
  marker(x + w + 6, cY + cH - 52, 5);
  marker(x + w + 6, 132, 6);
  legend([
    'Best of N stars the lowest error rate once takes and checks finish; toast “Kept C: closest…”.',
    'Heard as: word diff of the transcribed take. Heard word above the struck script word; WER badge.',
    'Director’s notes on a take: Warmer, Slower, Faster, More energy, Calmer, Whisper, + Note.',
    'A note makes a 3-take generation nested under its take: A, B (same Variation) and C Wildcard.',
    'Then… strip: the next steps for a speech clip, from the shared instrument registry.',
    'Generation header: voice, instructions, Variation, seeds. Generations are listed newest first.',
  ]);
});

screen('03-speak-tag-menu', 'Speak: tag menu and an invalid tag', 'desktop', () => {
  frameDesktop('Speak');
  speakEditor(108, 560, {
    tokens: ["Okay, here's the plan: we leave at seven.", { k: 'mark', id: 'bad' }, { k: 'bad', s: '[pause:0.3]' }, 'I know, I know.', { k: 'br' }, '[', { k: 'caret', tight: true }, { k: 'mark', id: 'caret' }],
    count: 75,
  });
  speakControls(108, 560, { pauses: true });
  takesEmpty(692, 376);
  const b = S.marks.bad;
  overlay(() => {
    const tw = measure('Below 0.35 s: read as plain text', 12) + 20;
    panel(b.x, b.y - 52, tw, 28, { rx: 4, fill: C.g6 });
    text(b.x + 10, b.y - 33, 'Below 0.35 s: read as plain text', { size: 12, fill: C.w });
  });
  const c = S.marks.caret;
  overlay(() => {
    const rows = ['0.35', '0.5', '0.65', '0.85', '1.15', '1.5', '2', '2.8', '3.7', '5'];
    menu(c.x - 8, c.y + 12, 200, [
      { header: 'Pause' },
      ...rows.map((r, i) => ({ label: `[pause:${r}]`, hint: `${r} s`, active: i === 1 })),
    ]);
  });
  toast(588, 790, 'Pause marks on: the model reads [pause] tags as timed gaps');
  marker(c.x + 200, c.y + 14, 1);
  marker(b.x - 22, b.y - 50, 2);
  marker(672, 300, 3);
  marker(84, 488, 4);
  legend([
    'Typing [ opens the tag menu: pause rows 0.35–5 s. Speaker rows appear only with several voices.',
    'Invalid tags get a wavy underline and a tooltip, e.g. “Below 0.35 s: read as plain text”.',
    'Counter n / 4096 (mono).',
    'Inserting a pause turns Pause marks on and shows the toast.',
  ]);
});

screen('04-speak-delivery-grid', 'Speak: delivery grid', 'desktop', () => {
  frameDesktop('Speak', { shelf: false });
  speakEditor(108, 700, { tokens: SCRIPT_TOKENS, count: 103 });
  speakControls(108, 700, { instructions: INSTR, pauses: true });
  const x = 832;
  const w = 476;
  rect(x, 104, w, 96, { fill: C.g1 });
  text(x + 12, 126, 'Delivery grid', { size: 14, weight: 700 });
  text(x + w - 12, 126, '×', { size: 18, anchor: 'end' });
  input(x + 12, 156, 140, 'Dimension A', 'Pace', { select: true });
  input(x + 164, 156, 170, 'Dimension B (optional)', 'Energy', { select: true });
  button(x + w - 12 - btnW('Render grid', { primary: true }), 156, 'Render grid', { primary: true });
  text(x, 232, 'Takes', { size: 18 });
  genHeader(x, 254, w, `Grid · Pace × Energy · '${INSTR}' · Balanced · seed 4127`);
  const gx = x + 72;
  const cw = (w - 72 - 16) / 3;
  const ch = 84;
  text(gx, 278, 'Pace →', { size: 12, weight: 700, fill: C.g5 });
  ['slow', 'natural', 'fast'].forEach((v, i) => text(gx + i * (cw + 8) + cw / 2, 298, v, { size: 12, anchor: 'middle' }));
  text(x, 298, 'Energy ↓', { size: 12, weight: 700, fill: C.g5 });
  const wers = [['0.0%', '0.0%', '5.3%'], ['0.0%', '0.0%', '0.0%'], ['0.0%', '5.3%', '10.5%']];
  ['calm', 'neutral', 'excited'].forEach((rv, r) => {
    const cy = 308 + r * (ch + 8);
    text(x, cy + 46, rv, { size: 12 });
    ['slow', 'natural', 'fast'].forEach((cv, c) => {
      const cx = gx + c * (cw + 8);
      const hot = r === 2 && c === 0;
      rect(cx, cy, cw, ch, { stroke: hot ? C.g6 : C.g4, fill: C.w });
      if (hot) rect(cx + 1, cy + 1, cw - 2, ch - 2, { fill: 'none', stroke: C.g6 });
      text(cx + 8, cy + 18, `${cv} · ${rv}`, { size: 12, maxW: cw - 16 });
      const aw = hot ? btnW('Adopt', { small: true }) + 6 : 0;
      wave(cx + 8, cy + 26, cw - 16 - aw, 22, 20 + r * 3 + c);
      if (hot) playhead(cx + 40, cy + 24, 26);
      if (hot) button(cx + cw - 8 - aw + 6, cy + 24, 'Adopt', { small: true });
      badge(cx + 8, cy + 56, `WER ${wers[r][c]}`);
    });
  });
  const hy = 308 + 2 * (ch + 8);
  text(gx + 8, hy + ch + 18, '▶ playing while hovered', { size: 12, weight: 700 });
  genHeader(x, 620, w, `▸ Harper · '${INSTR}' · Balanced · 3 takes`);
  marker(x - 22, 150, 1);
  marker(x + w + 6, 246, 2);
  marker(x - 22, 280, 3);
  marker(gx + 180, hy + ch + 4, 4);
  marker(gx - 20, hy + 52, 5);
  legend([
    'Dimension A (required) and B (optional): Pace, Energy, Emotion, Volume. Render grid: 3 or 9 cells.',
    'All cells share one seed (locked, else one new seed), so only the delivery differs.',
    'Matrix: A values across, B values down, with axis labels. Each cell: mini wave, labels, WER.',
    'Desktop: hovering a cell for 300 ms plays it, leaving stops. Click auditions it.',
    'Adopt sets the instructions to that cell’s instructions and stars its take.',
  ]);
});

screen('05-speak-drag', 'Speak: dragging a clip (drop matrix)', 'desktop', () => {
  frameDesktop('Speak', { shelfOpts: { dragging: 4 } });
  speakEditor(108, 560, { tokens: ["Okay, here's the plan: we leave at seven."], count: 41 });
  speakControls(108, 560, {});
  takesEmpty(692, 376);
  dim(100, 480, 576, 220);
  dim(684, 100, 400, 600);
  dim(1110, 140, 320, 450);
  dropTarget(108, 132, 560, 200, 'Transcribe into the script');
  dropTarget(108, 370, 300, 32, 'Use as voice');
  dropTarget(108, 428, 408, 32, 'Match this delivery');
  overlay(() => {
    push('<g opacity="0.92">');
    clipCard(300, 214, 300, CLIPS[4], { fill: C.g1 });
    push('</g>');
    cursor(320, 240);
  });
  marker(1090, 600, 1);
  marker(278, 222, 2);
  marker(674, 140, 3);
  marker(84, 590, 4);
  legend([
    'The dragged shelf card leaves a dashed placeholder. Take cards, ResultCards, notes drag too.',
    'The card follows the cursor as material (application/x-zonos-material).',
    'Valid targets: dashed outline + effect label: script, voice picker, instructions.',
    'Targets that can’t take a clip dim. On phone the same effects are in the clip’s menu.',
  ]);
});

screen('06-voicepicker', 'VoicePicker open', 'desktop', () => {
  frameDesktop('Speak');
  speakEditor(108, 560, { tokens: SCRIPT_TOKENS, count: 103 });
  speakControls(108, 560, { instructions: INSTR, pauses: true });
  takesEmpty(692, 376);
  overlay(() => {
    const x = 108;
    const w = 440;
    const y = 408;
    panel(x, y, w, 414);
    input(x + 12, y + 12, w - 24, null, 'Search by name or language', { ph: true });
    let cy = y + 52;
    const row = (name, meta, o = {}) => {
      if (o.sel) rect(x + 4, cy, w - 8, 30, { fill: C.g2, stroke: false });
      if (o.dot !== false) circle(x + 20, cy + 15, 5, { fill: C.g4, stroke: false });
      const nw = text(x + 32, cy + 20, name, { size: 14, weight: 700 });
      let mx = x + 40 + nw;
      if (meta) mx += text(mx, cy + 20, meta, { size: 12, fill: C.g5 }) + 8;
      if (o.chip) chip(mx, cy + 3, o.chip);
      if (o.sel) text(x + w - 56, cy + 20, '✓', { size: 14 });
      if (o.preview !== false) icon(x + w - 32, cy + 5, '▶');
      cy += 32;
    };
    const head = (s) => {
      text(x + 12, cy + 16, s, { size: 12, weight: 700, fill: C.g5 });
      cy += 24;
    };
    row('Default', 'the model’s own voice, no reference', { dot: false, preview: false });
    head('Your voices');
    row('ana_test', 'Ana, from the team sync');
    head('Starter voices');
    text(x + 20, cy + 14, 'English · English', { size: 12, fill: C.g5 });
    cy += 20;
    row('Callum', 'EN · M', { chip: 'Roomy' });
    row('Harper', 'EN · F', { sel: true });
    text(x + 20, cy + 14, 'French · Français', { size: 12, fill: C.g5 });
    cy += 20;
    row('Bastien', 'FR · M');
    row('Margaux', 'FR · F');
    line(x + 8, cy + 3, x + w - 8, cy + 3, { stroke: C.g3 });
    cy += 8;
    row('Clip…', 'choose or drop a shelf clip', { dot: false, preview: false });
    row('Several speakers…', 'an ordered list of voices', { dot: false, preview: false });
  });
  marker(556, 420, 1);
  marker(556, 486, 2);
  marker(556, 538, 3);
  marker(556, 588, 4);
  marker(556, 760, 5);
  legend([
    'Searchable listbox: type to filter on display name, name and language; arrows + Enter.',
    'Default (no reference). “Your voices”: server voices of your own, newest first.',
    'Starter voices grouped by language (English name order; preferLanguage group first).',
    'Row: color dot, name, LANG · F|M, tag chips (Roomy, Read style), Preview button.',
    'Clip… (a shelf clip, optional region) and Several speakers… (ordered refs, with a warning).',
  ]);
});

function starterCard(x, y, w, v) {
  rect(x, y, w, 138);
  circle(x + 18, y + 22, 5, { fill: C.g4, stroke: false });
  text(x + 30, y + 28, v.name, { size: 18 });
  text(x + 14, y + 50, `${v.lang} · ${v.ga}`, { size: 12, fill: C.g5 });
  text(x + 14, y + 72, v.blurb, { size: 14, maxW: w - 28 });
  let cx = x + 14;
  for (const t of v.tags ?? []) cx += chip(cx, y + 82, t) + 6;
  button(x + 14, y + 112 - 6, '▶ Preview', { small: true });
  button(x + 24 + btnW('▶ Preview', { small: true }), y + 106, 'Use in Speak', { small: true });
}

function voicesBase() {
  frameDesktop('Voices', { headerRight: 150 });
  button(1068 - btnW('New voice', { primary: true }), 40, 'New voice', { primary: true });
  text(108, 128, 'Your voices', { size: 18 });
  rect(108, 140, 960, 58);
  circle(126, 169, 5, { fill: C.g4, stroke: false });
  text(140, 164, 'ana_test', { size: 14, weight: 700 });
  text(140, 184, '12.4 s · Ana, from the team sync · made today', { size: 12, fill: C.g5 });
  let bx = 1056;
  for (const l of ['Delete', 'Copy name', 'Use in Speak', '▶ Preview'].map((s) => s)) {
    bx -= btnW(l, { small: true });
    button(bx, 156, l, { small: true });
    bx -= 8;
  }
  rect(108, 208, 960, 34, { dashed: true, fill: C.g1 });
  text(588, 230, 'Drop a clip here to make a voice', { size: 12, anchor: 'middle', fill: C.g5 });
  text(108, 282, 'Starter voices', { size: 18 });
  input(108, 300, 220, null, 'All languages', { select: true });
  seg(344, 302, ['All', 'Female', 'Male'], 0);
  input(848, 300, 220, null, 'Search starter voices', { ph: true, size: 12 });
  const V = [
    { name: 'Harper', lang: 'English · English', ga: 'F · 30s', blurb: 'Warm American storyteller' },
    { name: 'Callum', lang: 'English · English', ga: 'M · 30s', blurb: 'Deep, laid-back Aussie commentator', tags: ['Roomy'] },
    { name: 'Margaux', lang: 'French · Français', ga: 'F · 40s', blurb: 'Curious French science host' },
    { name: 'Bastien', lang: 'French · Français', ga: 'M · 20s', blurb: 'Brisk French geopolitics analyst' },
    { name: 'Giulia', lang: 'Italian · Italiano', ga: 'F · 30s', blurb: 'Witty Italian podcaster' },
    { name: 'Valeria', lang: 'Spanish · Español', ga: 'F · 30s', blurb: 'Energetic, unfiltered Spanish host', tags: ['Roomy'] },
  ];
  V.forEach((v, i) => starterCard(108 + (i % 3) * 328, 348 + Math.floor(i / 3) * 150, 304, v));
}

screen('07-voices', 'Voices', 'desktop', () => {
  voicesBase();
  rect(108, 660, 960, 162, { dashed: true, fill: C.g1 });
  text(124, 682, 'Inset: when no starter voice is installed on the server', { size: 12, weight: 700, fill: C.g5 });
  rect(124, 694, 928, 114);
  text(140, 720, 'Starter voices aren’t installed on this server.', { size: 14, weight: 700 });
  text(140, 742, 'Register them once from a machine that can reach it:', { size: 12, fill: C.g5 });
  rect(140, 754, 800, 36, { fill: C.g1 });
  text(152, 777, 'node studio/scripts/seed-voices.mjs --upstream http://dgxh100-042:8000', { size: 14 });
  button(956, 756, 'Copy');
  marker(84, 150, 1);
  marker(84, 214, 2);
  marker(84, 304, 3);
  marker(84, 360, 4);
  marker(84, 700, 5);
  marker(1074, 42, 6);
  legend([
    '“Your voices”: name, duration, description; Preview, Use in Speak, Copy name, Delete (confirm).',
    'The page is a drop target: a clip dropped here opens New voice with it.',
    'Starter voices filters: language (English · native), gender All / Female / Male, search.',
    'Card: name, “English · native”, “F · 30s”, blurb, tag chips (Roomy, Read style), Preview.',
    'Not installed: the seed command with the upstream from /_studio/info, and Copy.',
    'New voice opens the create dialog (source: record, upload, shelf clip or take).',
  ]);
});

screen('08-new-voice', 'New voice dialog', 'desktop', () => {
  voicesBase();
  backdrop();
  overlay(() => {
    const x = 400;
    const w = 640;
    const y = 70;
    panel(x, y, w, 690, { rx: 12 });
    text(x + 24, y + 44, 'New voice', { size: 24 });
    text(x + w - 24, y + 42, '×', { size: 18, anchor: 'end' });
    text(x + 24, y + 78, 'Source', { size: 12, fill: C.g5 });
    seg(x + 24, y + 86, ['Record', 'Upload', 'Shelf clip', 'Take'], 2);
    voiceButton(x + 330, y + 84, 286, 'Team sync', 'Upload · 4:12');
    wave(x + 24, y + 134, w - 48, 80, 6);
    region(x + 24, y + 134, (w - 48) * (20 / 252), 80);
    text(x + 24, y + 232, '0:00', { size: 12, fill: C.g5 });
    text(x + w - 24, y + 232, '4:12', { size: 12, anchor: 'end', fill: C.g5 });
    text(x + 24, y + 254, 'Region 0:00–0:20 · 20.0 s. Under 3 s clones poorly; only the first 240 s are used.', { size: 12 });
    input(x + 24, y + 296, w - 48, 'Name', 'ana test', { error: 'Letters, numbers, _ and - only, up to 64 characters' });
    text(x + 24, y + 368, 'Transcript of the clip', { size: 12, fill: C.g5 });
    toggle(x + w - 220, y + 356, 'Transcribe region', true, { size: 12 });
    textarea(x + 24, y + 382, w - 48, 76, null, "Hi everyone, thanks for joining. Let's start with the launch timeline. We moved it to Thursday.", { size: 14 });
    text(x + 24, y + 476, 'Filled by transcribing the region. Edit it if anything is wrong.', { size: 12, fill: C.g5 });
    input(x + 24, y + 514, w - 48, 'Description (optional)', 'Ana, from the team sync');
    checkbox(x + 24, y + 570, 'I have permission to clone this voice', true);
    const pw = btnW('Create voice', { primary: true });
    button(x + w - 24 - pw, y + 630, 'Create voice', { primary: true });
    button(x + w - 36 - pw - btnW('Cancel'), y + 630, 'Cancel');
    marker(x + w + 6, y + 134, 1);
    marker(x + w + 6, y + 240, 2);
    marker(x + w + 6, y + 296, 3);
    marker(x + w + 6, y + 382, 4);
    marker(x + w + 6, y + 568, 5);
  });
  legend([
    'Source waveform with a region that defaults to the first 20 s.',
    'Duration hint: <1 s blocks (“At least 1 s”), <3 s warns, >240 s “Only the first 240 s are used”.',
    'Name: live check against ^[A-Za-z0-9_-]{1,64}$, “default” reserved; 409 → “That name is taken”.',
    'Transcript of the clip: auto-filled by transcribing the region (speaker tags stripped), editable.',
    'Permission checkbox is required and sends consent=yes. Description is optional.',
  ]);
});

const DLG_LINES = [
  { cast: 'Harper', tokens: ["Okay, here's the plan: we leave at seven."], takes: 2, seed: 30 },
  { cast: 'Callum', tokens: ['Seven? On a Saturday?'], takes: 1, seed: 31, badge: 'Changed' },
  { cast: 'Harper', tokens: ['I know, I know.', { k: 'pill', s: '[pause:0.5]' }, "But we'll grab coffee on the way."], takes: 1, seed: 32, direct: 'Teasing, a little sheepish' },
  { cast: 'Callum', tokens: ["Fine. But you're buying."], takes: 0, seed: 33, badge: 'Draft' },
];

function dialogueLine(x, y, ln) {
  text(x, y + 21, '⋮⋮', { size: 14, fill: C.g4 });
  input(x + 20, y, 120, null, ln.cast, { select: true });
  const fx = x + 152;
  const fw = 420;
  const startIdx = S.parts.length;
  const last = flow(fx + 10, y + 21, fw - 20, ln.tokens, { size: 14, lh: 24 });
  const fh = last - y + 11;
  const saved = S.parts;
  S.parts = [];
  rect(fx, y, fw, fh);
  saved.splice(startIdx, 0, ...S.parts);
  S.parts = saved;
  button(x + 584, y + 3, 'Direct', { small: true, fill: ln.direct ? C.g2 : C.w });
  const tx = x + 656;
  if (ln.takes) {
    rect(tx, y, 120, 32, { fill: C.g1, stroke: C.g4 });
    wave(tx + 4, y + 4, 112, 24, ln.seed);
    let cx = tx + 128;
    for (let i = 0; i < ln.takes; i++) cx += chip(cx, y + 4, `t${i + 1}`, { active: i === ln.takes - 1 }) + 4;
    text(cx + 4, y + 22, '★', { size: 18 });
  } else {
    rect(tx, y, 120, 32, { fill: C.w, dashed: true });
    text(tx + 60, y + 21, 'No take yet', { size: 12, anchor: 'middle', fill: C.g4 });
  }
  button(x + 892, y + 3, 'Render', { small: true });
  text(x + 990, y + 21, '×', { size: 18, anchor: 'end' });
  let h = Math.max(32, fh);
  if (ln.direct) {
    input(fx, y + h + 6, fw, null, ln.direct, { h: 28, size: 12 });
    h += 34;
  }
  if (ln.badge) {
    badge(fx, y + h + 6, ln.badge, { outline: true });
    h += 26;
  }
  return h + 14;
}

function dialogueBase() {
  frameDesktop('Dialogue', { shelf: false });
  const sx = 108;
  text(sx, 124, 'Dialogues', { size: 12, weight: 700, fill: C.g5 });
  button(sx + 172 - 52, 106, 'New', { small: true, w: 52 });
  ['Coffee plan', 'Podcast intro', 'Untitled dialogue'].forEach((n, i) => {
    if (!i) rect(sx - 8, 140, 188, 32, { fill: C.g2, stroke: false });
    text(sx, 161 + i * 36, n, { size: 14, weight: i ? 400 : 700 });
  });
  line(296, 100, 296, 830, { stroke: C.g3 });
  const x = 312;
  let cx = x;
  cx += button(cx, 104, 'Render all', { primary: true }) + 8;
  for (const l of ['Play all', 'Export WAV', 'Save to shelf']) cx += button(cx, 104, l) + 8;
  cx += 16;
  slider(cx, 112, 170, 'Gap', 250 / 1500, '250 ms');
  cx += 194;
  cx += text(cx, 125, 'Variation', { size: 14 }) + 8;
  seg(cx, 106, ['Steady', 'Balanced', 'Adventurous'], 1);
  cx = x;
  cx += toggle(cx, 152, 'Pause marks', true) + 24;
  cx += toggle(cx, 152, 'Check lines', true) + 24;
  toggle(cx, 152, 'Flow (experimental): give each line the lines before it as context', false);
  text(x, 202, 'Cast', { size: 12, weight: 700, fill: C.g5 });
  cx = x + 40;
  for (const [n, meta] of [['Harper', 'EN · F'], ['Callum', 'EN · M']]) {
    rect(cx, 186, 330, 40, { fill: C.g1 });
    circle(cx + 16, 206, 6, { fill: C.g4, stroke: false });
    text(cx + 30, 211, n, { size: 14, weight: 700 });
    voiceButton(cx + 110, 192, 210, n, meta, { h: 28 });
    cx += 342;
  }
  button(cx, 190, '+ Add speaker');
  let y = 246;
  for (const ln of DLG_LINES) y += dialogueLine(x, y, ln);
  text(x + 152, y + 4, 'Drafted by the model: read before you render.', { size: 12, fill: C.g5 });
  const ty = 640;
  text(x, ty, 'Timeline', { size: 12, weight: 700, fill: C.g5 });
  const lx = x + 80;
  const lw = 996 - 80;
  const sec = lw / 12;
  for (let s = 0; s <= 12; s += 2) {
    rect(lx + s * sec, ty + 8, 1, 6, { rx: 0, fill: C.g4, stroke: false });
    text(lx + s * sec, ty + 28, `${s} s`, { size: 12, anchor: s === 12 ? 'end' : s ? 'middle' : 'start', fill: C.g5 });
  }
  const lanes = [['Harper', ty + 40], ['Callum', ty + 92]];
  for (const [n, ly] of lanes) {
    text(x, ly + 26, n, { size: 14, weight: 700 });
    rect(lx, ly, lw, 44, { fill: C.g1, stroke: false });
  }
  const block = (lane, t0, t1, dashed) => {
    const ly = lanes[lane][1] + 6;
    rect(lx + t0 * sec, ly, (t1 - t0) * sec, 32, { fill: dashed ? C.w : C.g2, dashed });
    if (!dashed) wave(lx + t0 * sec + 4, ly + 4, (t1 - t0) * sec - 8, 24, 40 + t0);
  };
  block(0, 0, 3.1);
  block(1, 3.35, 4.9);
  block(0, 5.15, 9.4);
  block(1, 9.65, 11.4, true);
  playhead(lx + 4.2 * sec, ty + 36, 108);
  return { x, ty, lx, sec };
}

screen('09-dialogue', 'Dialogue', 'desktop', () => {
  const d = dialogueBase();
  marker(84, 124, 1);
  marker(290, 106, 2);
  marker(290, 152, 3);
  marker(290, 192, 4);
  marker(290, 254, 5);
  marker(290, 330, 6);
  marker(290, 508, 7);
  marker(290, d.ty - 14, 8);
  legend([
    'Dialogues sub-list with New. Each dialogue is a doc that autosaves.',
    'Toolbar: Render all, Play all, Export WAV, Save to shelf, Gap, Variation (sent on every line).',
    'Pause marks, Check lines, and Flow (experimental, off): lines before as context.',
    'Cast: name, voice (single ref), color. Picking a starter voice renames “Speaker k”.',
    'Line: cast, text with tag pills, Direct (instructions), take strip (keeper wave, takes, star).',
    'Editing text, voice or instructions marks a line “Changed” (keeper kept). Render all redoes it.',
    'Drafted lines carry “Draft” and the footer “Drafted by the model: read before you render.”',
    'Timeline: one lane per cast member, keepers + gap, dashed estimates for lines without takes.',
  ]);
});

screen('10-dialogue-draft', 'Dialogue: draft with the model', 'desktop', () => {
  dialogueBase();
  backdrop();
  overlay(() => {
    const x = 420;
    const w = 600;
    const y = 110;
    panel(x, y, w, 560, { rx: 12 });
    text(x + 24, y + 42, 'Draft with the model', { size: 24 });
    text(x + w - 24, y + 40, '×', { size: 18, anchor: 'end' });
    input(x + 24, y + 86, w - 48, 'Topic', 'Leaving at seven for a Saturday road trip');
    text(x + 24, y + 144, 'Speakers (the cast; at least 2)', { size: 12, fill: C.g5 });
    let cx = x + 24;
    for (const l of ['Harper ×', 'Callum ×']) cx += chip(cx, y + 152, l) + 6;
    chip(cx, y + 152, '+ Add', { dashed: true });
    input(x + 24, y + 210, 120, 'Lines', '8');
    text(x + 24, y + 274, 'Drafting… 3 of 8 lines', { size: 14, weight: 700 });
    button(x + w - 24 - btnW('Stop'), y + 256, 'Stop');
    rect(x + 24, y + 290, w - 48, 150, { fill: C.g1 });
    const L = [['Harper', 'Okay, so we leave at seven sharp.'], ['Callum', 'Seven? On a Saturday?'], ['Harper', 'The traffic gets bad after eight.']];
    L.forEach(([n, t], i) => {
      const nw = text(x + 40, y + 318 + i * 28, `${n}:`, { size: 14, weight: 700 });
      text(x + 48 + nw, y + 318 + i * 28, t, { size: 14 });
      badge(x + w - 40 - badgeW('Draft'), y + 304 + i * 28, 'Draft');
    });
    flow(x + 40, y + 318 + 3 * 28, w - 80, [{ k: 'muted', s: 'Callum: Then we' }, { k: 'caret' }]);
    text(x + 24, y + 464, 'Drafted by the model: read before you render. Lines are added with a Draft badge.', { size: 12, fill: C.g5 });
    const pw = btnW('Draft', { primary: true });
    button(x + w - 24 - pw, y + 508, 'Draft', { primary: true, disabled: true });
    button(x + w - 36 - pw - btnW('Cancel'), y + 508, 'Cancel');
    marker(x + w + 6, y + 86, 1);
    marker(x + w + 6, y + 152, 2);
    marker(x + w + 6, y + 266, 3);
    marker(x + w + 6, y + 460, 4);
  });
  legend([
    'Topic; prompt “Transcript of a conversation between <A> and <B> about <topic>.” (T 0.8, p 0.95).',
    'Speakers are the cast names (≥2; missing ones are added); Lines defaults to 8.',
    'Streams “Name: line” rows; stops the request once the line count is reached. Stop aborts.',
    'Model-written warning; lines join the dialogue with the Draft badge.',
  ]);
});

function converseBase(o = {}) {
  const segItems = ['Assistant', 'Interpreter'];
  const sw = segW(segItems);
  frameDesktop(o.interpreter ? 'Interpreter' : 'Converse', { headerRight: sw + 20, header: o.interpreter ? WS.Interpreter : WS.Converse });
  seg(1068 - sw, 40, segItems, o.interpreter ? 1 : 0);
}

function converseAssistant() {
  converseBase();
  const ox = 288;
  const oy = 290;
  circle(ox, oy, 120, { fill: C.g1, stroke: C.g3 });
  circle(ox, oy, 100, { fill: C.g2, stroke: C.g3, dashed: true });
  circle(ox, oy, 80, { fill: C.g3, stroke: false });
  text(ox, 444, 'Speaking', { size: 24, anchor: 'middle' });
  const modes = ['Hands-free', 'Hold to talk', 'Type'];
  seg(ox - segW(modes) / 2, 466, modes, 0);
  circle(ox, 548, 28, { fill: C.w });
  text(ox, 553, 'Mic', { size: 14, anchor: 'middle', weight: 700 });
  text(ox, 600, 'Speak any time to interrupt', { size: 12, anchor: 'middle', fill: C.g5 });
  const x = 492;
  const w = 576;
  text(x, 124, 'Coffee shop names', { size: 14, weight: 700 });
  let bx = x + w;
  for (const l of ['Settings', 'Conversations']) {
    bx -= btnW(l, { small: true });
    button(bx, 108, l, { small: true });
    bx -= 8;
  }
  line(x, 142, x + w, 142, { stroke: C.g3 });
  let y = 150;
  const user = (said, dur) => {
    rect(x + 120, y, w - 120, 50, { fill: C.g1, stroke: false });
    icon(x + 130, y + 6, '▶');
    text(x + 156, y + 20, `You · ${dur}`, { size: 12, weight: 700, fill: C.g5 });
    text(x + 130, y + 42, `You said: ${said}`, { size: 14, maxW: w - 140 });
    y += 60;
  };
  const asst = (lines, o = {}) => {
    text(x, y + 14, 'Assistant', { size: 12, weight: 700, fill: C.g5 });
    if (o.badge) badge(x + 70, y, o.badge, { outline: true });
    let ly = flow(x, y + 36, w - 40, lines, { size: 14, lh: 22 });
    if (o.latency) {
      ly += 20;
      text(x, ly, o.latency, { size: 12, fill: C.g5 });
    }
    y = ly + 18;
  };
  user("What's a good name for a coffee shop by the sea?", '2.4 s');
  asst(['How about Tide & Grind, or Salt and Crema? Both sound like a place you would walk to after a swim.'], { latency: '0.42 s to first word · 0.61 s to voice' });
  user('Something shorter.', '1.1 s');
  asst(['Short ones: Brew Bay, Drift, Swell, or …'], { badge: 'Interrupted', latency: '0.39 s to first word · 0.58 s to voice' });
  user('Drift! I like Drift.', '1.3 s');
  asst(["Drift is a great pick. It's short and calm, and", { k: 'caret' }]);
  icon(x, 772, '+');
  input(x + 30, 766, w - 30 - 80, null, 'Type a message, or drop a clip to attach it', { ph: true, size: 12 });
  button(x + w - btnW('Send'), 766, 'Send');
  return { x, w };
}

screen('11-converse', 'Converse: assistant', 'desktop', () => {
  const { x, w } = converseAssistant();
  marker(170, 180, 1);
  marker(420, 470, 2);
  marker(x + w - 20, 246, 3);
  marker(x - 22, 366, 4);
  marker(x - 22, 772, 5);
  marker(1072, 42, 6);
  legend([
    'Orb follows the mic or the voice level; the large label names the state (Listening, Hearing you…).',
    'Input mode: Hands-free (Silero VAD), Hold to talk (Space or the mic), Type. Composer always shown.',
    'Latency line: end of speech → first word → first audio.',
    'Barge-in: speaking over the reply stops it; the turn keeps its partial text and “ …”.',
    'Composer: type, or attach a clip (also a drop target) to the next turn.',
    'Assistant | Interpreter switch in the Converse header.',
  ]);
});

screen('12-converse-settings', 'Converse: settings drawer', 'desktop', () => {
  converseAssistant();
  overlay(() => {
    const x = 1040;
    const w = 400;
    rect(x, 0, w, 900, { rx: 0, fill: C.w });
    text(x + 24, 44, 'Assistant settings', { size: 18 });
    text(x + w - 24, 44, '×', { size: 18, anchor: 'end' });
    let y = 84;
    text(x + 24, y, 'Assistant voice', { size: 12, fill: C.g5 });
    voiceButton(x + 24, y + 8, w - 48, 'Harper', 'EN · F');
    text(x + 24, y + 58, 'A registered voice starts speaking sooner.', { size: 12, fill: C.g5 });
    y += 92;
    input(x + 24, y, w - 48, 'Speaking style', 'Friendly and relaxed, short sentences');
    y += 64;
    input(x + 24, y, 140, 'Max reply length (tokens)', '200');
    y += 58;
    toggle(x + 24, y, 'Interrupt by speaking', true);
    y += 44;
    slider(x + 24, y, w - 48, 'Sensitivity', (0.5 - 0.3) / 0.6, '0.50');
    text(x + 24, y + 38, 'Lower hears quieter speech; higher ignores more noise.', { size: 12, fill: C.g5 });
    y += 66;
    slider(x + 24, y, w - 48, 'End-of-turn pause', (600 - 300) / 1200, '600 ms');
    y += 48;
    toggle(x + 24, y, 'Save conversation audio', true);
    y += 40;
    toggle(x + 24, y, 'Text only (no voice)', false);
    marker(x + 4, 92, 1);
    marker(x + 4, 176, 2);
    marker(x + 4, 298, 3);
    marker(x + 4, 342, 4);
    marker(x + 4, 458, 5);
  });
  legend([
    'Assistant voice: Harper when installed, else Default; a hint recommends a registered voice.',
    'Speaking style (TTS instructions) and Max reply length (tokens, default 200).',
    'Interrupt by speaking (on): barge-in stops the reply and takes the next turn.',
    'Sensitivity 0.3–0.9 (default 0.5) and End-of-turn pause 300–1500 ms (default 600).',
    'Save conversation audio (on) puts turns on the shelf. Text only skips the voice.',
  ]);
});

function interpreterHalf(x, y, w, h, o) {
  rect(x, y, w, h, { fill: C.w });
  input(x + 16, y + 30, 170, 'Language', o.lang, { select: true });
  text(x + 202, y + 24, 'Voice', { size: 12, fill: C.g5 });
  seg(x + 202, y + 32, ['My voice', 'Registered ▾', 'Default'], 0);
  let my = y + 96;
  for (const m of o.msgs) {
    const mine = m.who === 'You said';
    const mw = w - 100;
    const mx = mine ? x + w - 16 - mw : x + 16;
    rect(mx, my, mw, 56, { fill: mine ? C.g1 : C.w, dashed: !!m.pending });
    text(mx + 12, my + 20, m.who, { size: 12, weight: 700, fill: C.g5 });
    text(mx + 12, my + 42, m.text, { size: 14, maxW: mw - 24, fill: m.pending ? C.g4 : C.g6 });
    my += 66;
  }
  const cx = x + w / 2;
  const cy = y + h - 96;
  circle(cx, cy, 48, { fill: o.active ? C.g3 : C.g1 });
  text(cx, cy + 5, o.active ? 'Listening' : 'Tap to talk', { size: 14, weight: 700, anchor: 'middle' });
  text(cx, cy + 72, o.hint, { size: 12, anchor: 'middle', fill: C.g5 });
}

screen('13-interpreter-desktop', 'Converse: interpreter (side by side)', 'desktop', () => {
  converseBase({ interpreter: true });
  toggle(108, 98, 'Face to face', false, { size: 12 });
  interpreterHalf(108, 128, 468, 694, {
    lang: 'Spanish',
    hint: 'Tap again or pause to finish',
    msgs: [
      { who: 'You said', text: '¿Dónde está la estación de tren?' },
      { who: 'Translated', text: 'Está a dos calles, a la izquierda.' },
      { who: 'You said', text: '¿Y hay un café cerca?' },
    ],
    active: true,
  });
  interpreterHalf(600, 128, 468, 694, {
    lang: 'English',
    hint: 'Tapping either button stops playback',
    msgs: [
      { who: 'Translated', text: 'Where is the train station?' },
      { who: 'You said', text: "It's two blocks down, on the left." },
      { who: 'Translated', text: 'translating…', pending: true },
    ],
  });
  marker(84, 98, 1);
  marker(84, 150, 2);
  marker(579, 165, 3);
  marker(84, 690, 4);
  marker(1072, 368, 5);
  legend([
    'Face to face (off on desktop, on on phone) rotates the top half 180°.',
    'Language per half (33 languages; Spanish top / English bottom by default).',
    'Voice: My voice (my recent utterances ≤20 s as reference) | a registered voice | Default.',
    'Tap to talk: capture until the end of speech or a second tap; becomes a turn clip.',
    'Each utterance: own transcript here; translation + its speech on the other half.',
  ]);
});

function listenInput(x, w) {
  rect(x, 100, w, 168);
  icon(x + 12, 112, 'Up');
  const nw = text(x + 40, 127, 'Team sync', { size: 14, weight: 700 });
  text(x + 48 + nw, 127, 'Upload · 4:12', { size: 12, fill: C.g5 });
  const sw = segW(['Wave', 'Spectrum']);
  seg(x + w - 12 - sw, 108, ['Wave', 'Spectrum'], 0);
  const bw = btnW('Change clip', { small: true });
  button(x + w - 24 - sw - bw, 109, 'Change clip', { small: true });
  wave(x + 12, 146, w - 24, 76, 6);
  region(x + 12 + (w - 24) * (30 / 252), 146, (w - 24) * (75 / 252), 76);
  text(x + 12, 242, '0:00', { size: 12, fill: C.g5 });
  text(x + w - 12, 242, '4:12', { size: 12, anchor: 'end', fill: C.g5 });
  const rw = text(x + 56, 242, 'Region 0:30–1:45 · every task uses only this part', { size: 12 });
  button(x + 66 + rw, 228, 'Clear region', { small: true, h: 22 });
}

screen('14-listen-transcribe', 'Listen: transcribe, selection toolbar', 'desktop', () => {
  frameDesktop('Listen');
  const x = 108;
  const w = 960;
  listenInput(x, w);
  tabsBar(x, 300, w, ['Transcribe', 'Translate', 'Describe', 'Ask', 'Notes'], 0);
  let cx = x;
  cx += toggle(cx, 330, 'Speaker labels', true) + 20;
  cx += toggle(cx, 330, 'Pause marks', false) + 20;
  input(cx, 324, 340, null, 'Context: words just before this recording (optional)', { ph: true, size: 12 });
  cx += 356;
  text(cx, 345, '▸ Instructions', { size: 14, fill: C.g5 });
  button(x + w - btnW('Transcribe', { primary: true }), 324, 'Transcribe', { primary: true });
  rect(x, 372, w, 288);
  const last = flow(x + 16, 404, w - 32, TRANSCRIPT.map((t, i) => (i === 4 ? { k: 'br', extra: 46 } : t)), { size: 14, lh: 30 });
  text(x + 16, last + 40, 'Transcript · just now', { size: 12, fill: C.g5 });
  text(x + w - 16, last + 40, 'Earlier results ▸', { size: 12, anchor: 'end', fill: C.g5 });
  const s = S.marks.sel;
  overlay(() => {
    const labels = TEXT_INSTR;
    const tw = labels.reduce((a, l) => a + btnW(l, { small: true }) + 4, 12);
    const tx = Math.min(s.x - 20, x + w - tw);
    panel(tx, s.y - 58, tw, 38, { rx: 19 });
    let bx = tx + 8;
    for (const l of labels) bx += button(bx, s.y - 52, l, { small: true }) + 4;
  });
  wrapRow(x, 674, w, ['Copy', 'Download .txt', 'Download .md', 'Re-speak', 'Make voice from this clip', 'Translate…']);
  thenStrip(x, 714, w, THEN.transcript);
  marker(84, 120, 1);
  marker(84, 330, 2);
  marker(84, 396, 3);
  marker(84, s.y - 52, 4);
  marker(84, 674, 5);
  marker(84, 714, 6);
  legend([
    'Input: drop, upload, record or choose a clip; region select limits every task. Wave | Spectrum.',
    'Transcribe options: Speaker labels (on), Pause marks (off), Context, Instructions (advanced).',
    'Transcript streams live; speaker chips rename (Ana), pause marks show as “0.5 s” chips.',
    'Selecting text shows the text instruments 8 px above the selection; Esc hides it.',
    'Actions: Copy, Download .txt / .md, Re-speak, Make voice from this clip, Translate….',
    'Then… strip for a transcript note.',
  ]);
});

screen('15-listen-ask', 'Listen: ask', 'desktop', () => {
  frameDesktop('Listen');
  const x = 108;
  const w = 960;
  listenInput(x, w);
  tabsBar(x, 300, w, ['Transcribe', 'Translate', 'Describe', 'Ask', 'Notes'], 3);
  const h = wrapRow(x, 326, w, [
    "Describe the speaker's voice and delivery: age, gender, pace, emotion.",
    'What sounds do you hear?',
    'Summarize what is said in one sentence.',
    'What language is spoken?',
  ], { chips: true });
  let y = 326 + h + 20;
  const qa = (q, a) => {
    const qw = measure(q, 14) + 28;
    rect(x + w - qw, y, qw, 36, { rx: 18, fill: C.g1 });
    text(x + w - qw + 14, y + 23, q, { size: 14 });
    y += 52;
    text(x, y + 4, 'Answer', { size: 12, weight: 700, fill: C.g5 });
    y = para(x, y + 26, w - 200, a, { size: 14 }) + 14;
    y += thenStrip(x, y, w, THEN.answer) + 24;
  };
  qa('Summarize what is said in one sentence.', 'The team moves the launch to Thursday, and Ana will update the release notes today.');
  qa('Who sounds least sure about the plan?', 'The second speaker hesitates before agreeing to Thursday and asks Ana to own the notes.');
  input(x, 772, w - 90, null, 'Ask a follow-up about this recording', { ph: true });
  button(x + w - 76, 772, 'Ask', { primary: true, w: 76 });
  marker(84, 328, 1);
  marker(84, 420, 2);
  marker(84, 500, 3);
  marker(84, 772, 4);
  legend([
    'Preset questions as chips; the first is the one Match delivery uses.',
    'A thread about the clip: the first message carries the audio; follow-ups are text only.',
    'Each answer is text material: its Then… strip offers Speak and Copy.',
    'Follow-up composer (temperature 0, up to 300 tokens, streaming).',
  ]);
});

screen('16-listen-notes', 'Listen: meeting notes', 'desktop', () => {
  frameDesktop('Listen');
  const x = 108;
  const w = 960;
  listenInput(x, w);
  tabsBar(x, 300, w, ['Transcribe', 'Translate', 'Describe', 'Ask', 'Notes'], 4);
  button(x, 324, 'Make notes', { primary: true });
  text(x + 130, 345, 'Runs the Meeting notes recipe: transcript, summary, action items.', { size: 12, fill: C.g5 });
  button(x + w - btnW('Export .md'), 324, 'Export .md');
  const colW = (w - 24) / 2;
  rect(x, 372, colW, 222);
  text(x + 16, 398, 'Summary', { size: 14, weight: 700 });
  let y = 424;
  for (const b of ['The launch moves to Thursday.', 'Speaker 2 agrees; the timeline is otherwise unchanged.', 'Ana owns the release notes, due today.']) {
    y = para(x + 32, y, colW - 48, `• ${b}`, { size: 14 }) + 24;
  }
  thenStrip(x + 16, 552, colW - 32, THEN.answer);
  const ax = x + colW + 24;
  rect(ax, 372, colW, 222);
  text(ax + 16, 398, 'Action items', { size: 14, weight: 700 });
  y = 424;
  for (const b of ['Ana: update the release notes today.', 'Team: confirm Thursday with support.']) {
    y = para(ax + 32, y, colW - 48, `• ${b}`, { size: 14 }) + 24;
  }
  thenStrip(ax + 16, 552, colW - 32, THEN.answer);
  rect(x, 608, w, 170);
  text(x + 16, 634, 'Transcript', { size: 14, weight: 700 });
  flow(x + 16, 664, w - 32, TRANSCRIPT.filter((t) => t.k !== 'mark').map((t) => (t.k === 'sel' ? t.s : t)), { size: 14, lh: 30 });
  text(x, 800, 'Written by the model: check it against the recording.', { size: 12, fill: C.g5 });
  marker(84, 326, 1);
  marker(84, 380, 2);
  marker(ax - 20, 380, 3);
  marker(84, 616, 4);
  marker(84, 786, 5);
  legend([
    'Make notes runs the built-in recipe “Meeting notes” (3 jobs). Export .md writes all three.',
    'Summary: “Summarize this recording in 3 bullet points.” (audio + question).',
    'Action items: “List the action items, one per line.” Each section has its Then… strip.',
    'Transcript with speaker labels; speaker chips rename across all three.',
    'Caption: “Written by the model: check it against the recording.”',
  ]);
});

screen('17-clip-menu-result', 'Clip menu and a ResultCard', 'desktop', () => {
  frameDesktop('Speak');
  speakEditor(108, 560, {});
  speakControls(108, 560, {});
  takesEmpty(692, 376);
  overlay(() => {
    const mx = 1150;
    const my = 40;
    menu(mx, my, 270, [
      { header: 'Team sync' },
      'Play', 'Download WAV', 'Rename', 'Open', '-',
      ...CLIP_INSTR.map((l, i) => ({ label: l, active: i === 0 })), '-',
      { label: 'Recipes', hint: '▸', active: true }, '-',
      'Delete',
    ]);
    const ry = my + 6 + 24 + 4 * 28 + 9 + 11 * 28 + 9;
    menu(mx - 276, ry - 6, 272, [{ header: 'Recipes' }, 'Translate in the original voice', 'Meeting notes']);
  });
  overlay(() => {
    const x = 620;
    const y = 604;
    const w = 440;
    panel(x, y, w, 190);
    text(x + 16, y + 26, 'Transcribe · Team sync', { size: 14, weight: 700 });
    text(x + w - 16, y + 26, '×', { size: 18, anchor: 'end' });
    flow(x + 16, y + 56, w - 32, [{ k: 'chip', s: 'Speaker 1' }, "Hi everyone, thanks for joining. Let's start with the launch timeline. We moved it", { k: 'caret' }], { size: 12, lh: 22 });
    button(x + 16, y + 92, 'Open', { small: true });
    button(x + 22 + btnW('Open', { small: true }), y + 92, 'Stop', { small: true });
    thenStrip(x + 16, y + 128, w - 32, THEN.transcript);
  });
  marker(1126, 40, 1);
  marker(1126, 196, 2);
  marker(850, 476, 3);
  marker(596, 608, 4);
  marker(596, 732, 5);
  legend([
    'Clip ⋯ menu: Play, Download WAV, Rename, Open, then the clip instruments in registry order.',
    'The 11 clip instruments are the same on every surface (menu, palette, drop, Then…).',
    'Recipes ▸: built-ins (Translate in the original voice, Meeting notes) and saved recipes.',
    'ResultCard for a run: label, streaming text, Open, Stop. The note persists either way.',
    'Its own Then… strip continues from the result.',
  ]);
});

screen('18-sound-generate', 'Sound: generate', 'desktop', () => {
  frameDesktop('Sound');
  const x = 108;
  seg(x, 100, ['Generate', 'Continue'], 0, { h: 32, size: 14 });
  const lw = 460;
  textarea(x, 162, lw, 96, 'Prompt', 'Heavy rain on a tin roof, distant thunder');
  const ch = wrapRow(x, 272, lw, [
    'Heavy rain on a tin roof, distant thunder',
    'A busy café: espresso machine hissing, cups clinking, soft chatter',
    'Footsteps on gravel, slowing down',
    'An old wooden door creaking open',
  ], { chips: true });
  let y = 272 + ch + 30;
  slider(x, y, lw, 'Length', 7 / 59, '8 s');
  y += 46;
  let cx = x + text(x, y + 19, 'Variations', { size: 14 }) + 8;
  seg(cx, y, ['1', '2', '3', '4'], 1);
  y += 48;
  cx = x + text(x, y + 19, 'Variation', { size: 14 }) + 10;
  seg(cx, y, ['Steady', 'Balanced', 'Adventurous'], 1);
  text(cx, y + 46, 'server default · T 0.75 · p 0.69', { size: 12, fill: C.g5 });
  y += 78;
  text(x, y, '▸ Advanced: sampling, seed', { size: 14, fill: C.g5 });
  button(x, y + 20, 'Generate ⌘↵', { primary: true });
  const rx = 592;
  const rw = 476;
  text(rx, 162, 'Results', { size: 18 });
  [[551, 'Rain falling on a tin roof.'], [8812, 'Heavy rain and distant thunder outside.']].forEach(([seed, cap], i) => {
    const cy = 180 + i * 214;
    rect(rx, cy, rw, 200);
    icon(rx + 12, cy + 12, 'Sn');
    text(rx + 40, cy + 27, 'Heavy rain on a tin roof, distant thunder', { size: 14, maxW: rw - 60 });
    text(rx + 40, cy + 46, `Sound · 8.0 s · seed ${seed}`, { size: 12, fill: C.g5 });
    icon(rx + 12, cy + 70, '▶');
    wave(rx + 40, cy + 60, rw - 52, 40, 60 + i);
    text(rx + 12, cy + 128, 'Heard as', { size: 12, weight: 700, fill: C.g5 });
    text(rx + 80, cy + 128, cap, { size: 14 });
    thenStrip(rx + 12, cy + 152, rw - 24, THEN.sound);
  });
  marker(84, 166, 1);
  marker(84, 276, 2);
  marker(84, 420, 3);
  marker(rx - 22, 300, 4);
  marker(rx - 22, 336, 5);
  legend([
    'Prompt (also a drop target: a clip is described into it, text is inserted).',
    'Example chips fill the prompt.',
    'Length 1–60 s, Variations 1–4, Variation preset, Advanced sampling and seed as in Speak.',
    '“Heard as”: a caption check of each result (on by default) stored as a caption note.',
    'Then…: Continue…, Describe, More like this.',
  ]);
});

screen('19-sound-continue', 'Sound: continue, extend chain, spectrum', 'desktop', () => {
  frameDesktop('Sound');
  const x = 108;
  const w = 960;
  seg(x, 100, ['Generate', 'Continue'], 1, { h: 32, size: 14 });
  text(x, 160, 'Source', { size: 12, fill: C.g5 });
  const row = (y, h, label, meta, o = {}) => {
    rect(x, y, w, h, { dashed: o.pending, fill: o.pending ? C.g1 : C.w });
    icon(x + 12, y + 12, o.ic ?? 'Ct');
    text(x + 40, y + 27, label, { size: 14, weight: 700 });
    text(x + 40, y + 46, meta, { size: 12, fill: C.g5 });
  };
  row(168, 64, 'Rain on a tin roof', 'Sound · 8.0 s', { ic: 'Sn' });
  wave(x + 300, 176, w - 312 - btnW('Change', { small: true }) - 12, 48, 5);
  button(x + w - 12 - btnW('Change', { small: true }), 187, 'Change', { small: true });
  row(244, 64, 'Extension 1 · kept', '+8.0 s · seed 117 · Heard as: Rain continues on the roof.');
  wave(x + 480, 252, w - 492, 48, 70);
  row(320, 196, 'Extension 2 · kept', '+8.0 s · seed 2214 · Heard as: Rain with a roll of thunder.');
  const sw = segW(['Wave', 'Spectrum']);
  seg(x + w - 12 - sw, 330, ['Wave', 'Spectrum'], 1);
  const sx = x + 52;
  const sy = 384;
  const sww = w - 64;
  rect(sx, sy, sww, 120, { rx: 0, fill: C.w, stroke: C.g5 });
  hatch(sx, sy, sww, 22, 14);
  hatch(sx, sy + 22, sww, 40, 8);
  hatch(sx, sy + 62, sww, 58, 4);
  for (const [lbl, fy] of [['10k', sy + 18], ['1k', sy + 62], ['100', sy + 104]]) text(sx - 6, fy, lbl, { size: 12, anchor: 'end' });
  playhead(sx + sww * 0.35, sy, 120);
  row(528, 96, 'Extension 3 · pending', '+8.0 s · seed 90 · Heard as: Rain softening.', { pending: true });
  wave(x + 480, 536, w - 492, 40, 72);
  let bx = x + 40;
  bx += button(bx, 584, 'Keep', { small: true }) + 6;
  bx += button(bx, 584, 'Reroll', { small: true }) + 6;
  button(bx, 584, 'Discard', { small: true });
  slider(x, 650, 260, 'Extend by', 6 / 28, '8 s');
  button(x + 284, 646, 'Extend +8 s', { primary: true });
  button(x + 284 + btnW('Extend +8 s', { primary: true }) + 10, 646, 'Stitch: source + 2 kept (24.0 s)');
  thenStrip(x, 700, w, THEN.sound);
  marker(84, 176, 1);
  marker(84, 252, 2);
  marker(1072, 332, 3);
  marker(84, 536, 4);
  marker(84, 650, 5);
  marker(84, 700, 6);
  legend([
    'Source slot: drop or choose a clip; empty means “from silence”.',
    'Kept extensions in order, each with its check (caption, or a transcript for speech).',
    'Wave | Spectrum on an expanded card: log-frequency spectrogram, 100 Hz / 1 kHz / 10 kHz ticks.',
    'A new extension arrives pending: Keep, Reroll, Discard.',
    'Extend +N s (2–30) sends the last ≤30 s of source + kept. Stitch makes one stitch clip.',
    'Then… strip for the chain.',
  ]);
});

screen('20-text', 'Text: continue and read aloud', 'desktop', () => {
  frameDesktop('Text');
  const x = 108;
  const w = 960;
  const pw = seg(x, 100, ['Creative', 'Precise', 'Custom'], 0, { h: 32, size: 14 });
  let cx = x + pw + 24;
  for (const [l, f, v] of [['Temperature', 0.8 / 1.5, '0.8'], ['Top-p', 0.95, '0.95'], ['Repetition', 0.3 / 2, '1.3']]) {
    slider(cx, 104, 130, l, f, v);
    cx += 150;
  }
  slider(cx + 10, 104, 180, 'Max tokens', 180 / 780, '200');
  cx = x;
  cx += button(cx, 148, 'Continue ⌘↵', { primary: true }) + 10;
  cx += button(cx, 148, 'Open in Speak') + 10;
  button(cx, 148, 'Send to Dialogue');
  const raW = btnW('Read aloud ▾');
  button(x + w - raW, 148, 'Read aloud ▾');
  rect(x, 196, w, 480);
  const last = flow(x + 24, 236, 620, [
    'The lighthouse keeper had not seen a ship in eleven years, until',
    { k: 'gen', s: 'one grey morning a schooner limped into the bay, its sails torn and its deck empty. He watched it drift past the rocks and knew, the way you know weather, that someone had sent it to him.' },
  ], { size: 14, lh: 28 });
  let bx = x + 24;
  bx += button(bx, last + 26, 'Accept', { small: true }) + 6;
  button(bx, last + 26, 'Undo continuation', { small: true });
  text(x + 24, 660, 'Typing or clicking Accept keeps the continuation.', { size: 12, fill: C.g5 });
  const pwid = 320;
  const px = x + w - pwid;
  overlay(() => {
    const py = 186;
    panel(px, py, pwid, 268);
    text(px + 16, py + 26, 'Read aloud', { size: 14, weight: 700 });
    seg(px + 16, py + 40, ['Selection', 'Whole document'], 1);
    let ry = py + 82;
    for (const [n, m, sel] of [['Default', '', false], ['Harper', 'EN · F', true], ['Callum', 'EN · M', false], ['Margaux', 'FR · F', false]]) {
      if (sel) rect(px + 4, ry, pwid - 8, 30, { fill: C.g2, stroke: false });
      const nw = text(px + 16, ry + 20, n, { size: 14, weight: 700 });
      if (m) text(px + 24 + nw, ry + 20, m, { size: 12, fill: C.g5 });
      ry += 32;
    }
    button(px + pwid - 16 - btnW('Read', { primary: true }), ry + 10, 'Read', { primary: true });
  });
  marker(84, 104, 1);
  marker(84, 150, 2);
  marker(84, 226, 3);
  marker(84, last + 30, 4);
  marker(px - 24, 196, 5);
  legend([
    'Presets Creative (T 0.8, p 0.95, rep 1.3, default), Precise (greedy), Custom; the dials they move.',
    'Continue (⌘↵) streams a completion; Open in Speak and Send to Dialogue use the document.',
    'The continuation stays highlighted until you type or Accept.',
    'Accept removes the highlight; Undo continuation removes the text.',
    'Read aloud: pick a voice; >4096 chars is split and stitched with 300 ms gaps into one clip.',
  ]);
});

screen('21-clip-detail', 'Clip detail', 'desktop', () => {
  frameDesktop(null, { shelf: false, header: ["Okay, here's the plan… · French", 'Speech · 6.8 s · made 2 min ago'], headerRight: 360 });
  let bx = 1308;
  for (const l of ['⋯', 'Remix', 'Download WAV', '▶ Play']) {
    bx -= btnW(l);
    button(bx, 40, l);
    bx -= 8;
  }
  const x = 108;
  const w = 760;
  rect(x, 100, w, 176);
  const sw = segW(['Wave', 'Spectrum']);
  seg(x + w - 12 - sw, 108, ['Wave', 'Spectrum'], 0);
  wave(x + 12, 144, w - 24, 92, 3);
  region(x + 12 + (w - 24) * (1.2 / 6.8), 144, (w - 24) * (2.7 / 6.8), 92);
  text(x + 12, 128, 'Region 1.2–3.9 s', { size: 12, weight: 700 });
  wrapRow(x + 12, 244, w - 24, ['Crop to new clip', 'Transcribe', 'Translate…', 'Describe', 'Ask…', 'More ▾']);
  thenStrip(x, 288, w, THEN.speech);
  rect(x, 330, w, 132);
  text(x + 16, 354, 'Made by', { size: 14, weight: 700 });
  let cx = x + 16;
  const chain = ["Okay, here's the plan…", '→', 'Translate · French', '→', 'translation note', '→', 'Speak in voice · clip', '→', 'this clip'];
  for (const c of chain) {
    if (c === '→') cx += text(cx, 386, '→', { size: 14 }) + 6;
    else cx += chip(cx, 370, c, { active: c.startsWith('Translate') || c.startsWith('Speak') }) + 6;
  }
  button(x + 16, 412, 'Run this on another clip…', { small: true });
  button(x + 26 + btnW('Run this on another clip…', { small: true }), 412, 'Save as recipe…', { small: true });
  rect(x, 476, w, 200);
  text(x + 16, 500, 'Notes', { size: 14, weight: 700 });
  text(x + 16, 526, 'Transcript · 1 min ago', { size: 12, weight: 700, fill: C.g5 });
  flow(x + 16, 556, w - 32, [{ k: 'chip', s: 'Speaker 1' }, "D'accord, voici le plan : on part à sept heures. Je sais, je sais. Mais on prendra un café en route."], { size: 14, lh: 28 });
  thenStrip(x + 16, 608, w - 32, THEN.transcript);
  text(x + 16, 660, 'Earlier results ▸', { size: 12, fill: C.g5 });
  const px = 892;
  const pwid = 416;
  rect(px, 100, pwid, 420);
  text(px + 16, 126, 'Provenance', { size: 14, weight: 700 });
  const kv = [['Route', '/v1/audio/speech'], ['Seed', '5512'], ['Voice', "Clip: Okay, here's the plan… (0–30 s)"], ['TTFA', '0.21 s'], ['Finish', 'stop'], ['Source', "Okay, here's the plan…"]];
  kv.forEach(([k, v], i) => {
    text(px + 16, 156 + i * 24, k, { size: 12, fill: C.g5 });
    text(px + 90, 156 + i * 24, v, { size: 14, maxW: pwid - 106 });
  });
  rect(px + 16, 300, pwid - 32, 160, { fill: C.g1 });
  const J = ['{ "input": "D\'accord, voici le plan…",', '  "ref_audio": { "clipId": "8f3c…" },', '  "ref_text": "Okay, here\'s the plan…",', '  "seed": 5512, "response_format": "pcm",', '  "instrument": "speak-in" }'];
  J.forEach((l, i) => text(px + 28, 324 + i * 24, l, { size: 12 }));
  button(px + pwid - 16 - btnW('Copy params', { small: true }), 474, 'Copy params', { small: true });
  rect(px, 536, pwid, 140);
  text(px + 16, 562, 'Derived clips', { size: 14, weight: 700 });
  para(px + 16, 590, pwid - 32, 'None yet. Clips made from this one appear here.', { size: 14, fill: C.g5 });
  marker(84, 150, 1);
  marker(84, 290, 2);
  marker(84, 340, 3);
  marker(84, 486, 4);
  marker(px - 22, 110, 5);
  marker(px - 22, 546, 6);
  marker(bx + 4, 18, 7);
  legend([
    'Large waveform (Wave | Spectrum) with a region: Crop to new clip, or instruments on the region.',
    'Then… strip for this clip.',
    '“Made by”: the chain as chips; Run this on another clip… and Save as recipe… (≥2 steps).',
    'Notes: each note is text material with its own Then… strip; speakers rename here.',
    'Provenance: route, params JSON (copy), seed, voice, TTFA, finish reason, source clips.',
    'Derived clips: every clip whose sources include this one.',
    'Remix opens the originating workspace prefilled with a locked seed.',
  ]);
});

screen('22-shelf-lineage', 'Shelf: lineage view', 'desktop', () => {
  frameDesktop('Speak', { shelfOpts: { lineage: true } });
  speakEditor(108, 560, {});
  speakControls(108, 560, {});
  takesEmpty(692, 376);
  marker(1080, 98, 1);
  marker(1080, 176, 2);
  marker(1080, 210, 3);
  marker(1080, 270, 4);
  marker(1080, 420, 5);
  legend([
    'Recent | Lineage toggle; the choice is remembered.',
    'Roots: clips without a source. Children (sources[0]) sit under them, newest first, 16 px indent.',
    'Notes come first under their clip as compact rows: kind icon and the first 60 characters.',
    'Clip rows open the clip; note rows open the note in Listen.',
    'Roots from the last 24 h start expanded; older ones start collapsed. Search keeps matches open.',
  ]);
});

screen('23-command-palette', 'Command palette', 'desktop', () => {
  frameDesktop('Speak');
  speakEditor(108, 560, {});
  speakControls(108, 560, {});
  takesEmpty(692, 376);
  backdrop();
  overlay(() => {
    const x = 420;
    const y = 60;
    const w = 600;
    panel(x, y, w, 770, { rx: 12 });
    input(x + 16, y + 16, w - 32, null, 'Type a command or search clips', { ph: true, h: 40 });
    text(x + w - 32, y + 41, '⌘K', { size: 12, anchor: 'end', fill: C.g5 });
    let cy = y + 72;
    const head = (s) => {
      text(x + 20, cy + 16, s, { size: 12, weight: 700, fill: C.g5 });
      cy += 24;
    };
    const row = (s, hint, active) => {
      if (active) rect(x + 8, cy, w - 16, 26, { fill: C.g2, stroke: false });
      text(x + 20, cy + 18, s, { size: 14 });
      if (hint) text(x + w - 20, cy + 18, hint, { size: 12, anchor: 'end', fill: C.g5 });
      cy += 26;
    };
    head('Team sync (focused clip)');
    CLIP_INSTR.forEach((l, i) => row(l, i === 0 ? '↵' : null, i === 0));
    row('Recipes ▸');
    head('Go to');
    NAV.forEach((n, i) => row(n, `g ${'sdclotv'[i]}`));
    head('Actions');
    ['New recording', 'Upload audio', 'Toggle theme', 'Toggle shelf', 'Export library'].forEach((l, i) => row(l, i === 3 ? '\\' : null));
    marker(x - 24, y + 76, 1);
    marker(x - 24, y + 386, 2);
    marker(x - 24, y + 418, 3);
    marker(x - 24, y + 612, 4);
    marker(x - 24, y + 20, 5);
  });
  legend([
    'The focused clip (shelf card, take card or clip detail) lists its instruments first.',
    'Recipes for the clip: built-ins and saved recipes whose first step takes a clip.',
    'Go to every workspace (g then s, d, c, l, o, t, v).',
    'Actions: New recording, Upload audio, Toggle theme, Toggle shelf, Export library.',
    'Typing fuzzy-searches clip names; Enter opens the clip. Selected text lists text instruments.',
  ]);
});

screen('24-activity-errors', 'Activity, errors, status states', 'desktop', () => {
  frameDesktop('Speak', { activity: 3 });
  speakEditor(108, 560, { tokens: SCRIPT_TOKENS, count: 103 });
  speakControls(108, 560, { instructions: INSTR, pauses: true, variations: 2 });
  takesEmpty(692, 376);
  overlay(() => {
    const x = 84;
    const y = 470;
    const w = 380;
    panel(x, y, w, 200);
    text(x + 16, y + 26, 'Activity', { size: 14, weight: 700 });
    text(x + w - 16, y + 26, '2 running · 1 queued', { size: 12, anchor: 'end', fill: C.g5 });
    const jobs = [['Speech · take A', '2.1 s'], ['Transcribe · Team sync', '5.4 s'], ['Sound · Rain on a tin roof', 'Queued']];
    jobs.forEach(([l, t], i) => {
      const jy = y + 44 + i * 36;
      text(x + 16, jy + 18, l, { size: 14 });
      text(x + w - 80, jy + 18, t, { size: 12, anchor: 'end', fill: C.g5 });
      button(x + w - 16 - 56, jy, 'Stop', { small: true, w: 56 });
    });
    button(x + w - 16 - btnW('Stop all', { small: true }), y + 160, 'Stop all', { small: true });
    text(x + 16, y + 178, '⌘. stops all', { size: 12, fill: C.g5 });
  });
  toast(588, 780, 'Server busy: its queue is full. Try again in a moment.', 'Retry');
  rect(692, 520, 376, 220, { dashed: true, fill: C.g1 });
  text(708, 544, 'Inset: status pill states', { size: 12, weight: 700, fill: C.g5 });
  const states = [['●', 'Ready · zonos3-small'], ['○', 'Loading model…'], ['◐', 'Shutting down'], ['✕', 'Can’t reach server']];
  states.forEach(([g, l], i) => {
    const sy = 560 + i * 42;
    rect(708, sy, 260, 32, { rx: 16 });
    text(724, sy + 21, g, { size: 14 });
    text(744, sy + 21, l, { size: 14 });
  });
  text(708, 734, 'Not Ready: primary actions disabled, tooltip = state.', { size: 12, fill: C.g5 });
  marker(4, 630, 1);
  marker(470, 520, 2);
  marker(330, 786, 3);
  marker(672, 524, 4);
  legend([
    'Activity badge = running + queued model requests (limit 6 at once; extra ones show Queued).',
    'Popover: label, elapsed, Stop per job, Stop all (⌘. / Ctrl+.). Finished jobs leave after 4 s.',
    'Errors: one message per status (429 here) as a toast; Retry when the action can be redone.',
    'Status pill states with icon + text: Ready, Loading model…, Shutting down, Can’t reach server.',
  ]);
});

screen('25-settings', 'Settings', 'desktop', () => {
  frameDesktop('Settings');
  const x = 108;
  const w = 640;
  let y = 120;
  const section = (t) => {
    text(x, y, t, { size: 18 });
    line(x, y + 10, x + w, y + 10, { stroke: C.g3 });
    y += 36;
  };
  section('Appearance');
  text(x, y + 18, 'Theme', { size: 14 });
  seg(x + 200, y, ['System', 'Dark', 'Light'], 0);
  y += 56;
  section('Behavior');
  for (const l of ['Autoplay new results', 'Check takes by transcribing them', 'Save conversation audio']) {
    toggle(x, y, l, true);
    y += 34;
  }
  y += 18;
  section('Storage');
  text(x, y + 4, 'Using 184 MB of 2.1 GB available to this site', { size: 14 });
  rect(x, y + 16, w, 6, { rx: 3, fill: C.g2, stroke: false });
  rect(x, y + 16, w * 0.09, 6, { rx: 3, fill: C.g6, stroke: false });
  y += 40;
  toggle(x, y, 'Keep data on this device (ask the browser not to evict it)', true);
  y += 40;
  let cx = x;
  cx += button(cx, y, 'Export library (zip)') + 8;
  cx += button(cx, y, 'Import (zip)') + 8;
  button(cx, y, 'Clear library…');
  y += 64;
  section('Server');
  for (const [k, v] of [['Upstream', 'http://dgxh100-042:8000'], ['Model', 'zonos3-small'], ['Status', '● Ready']]) {
    text(x, y + 4, k, { size: 12, fill: C.g5 });
    text(x + 200, y + 4, v, { size: 14 });
    y += 28;
  }
  marker(84, 104, 1);
  marker(84, 196, 2);
  marker(84, 340, 3);
  marker(84, 520, 4);
  legend([
    'Theme: System (default), Dark, Light.',
    'Autoplay new results, Check takes by transcribing them, Save conversation audio (all on).',
    'Storage: usage, Keep data on this device (persist), Export / Import zip, Clear library (confirm).',
    'Server: upstream URL (from the studio server), model id, status.',
  ]);
});

// ── phone ─────────────────────────────────────────────────────────────────────────────────────
screen('P1-phone-speak', 'Phone: Speak', 'phone', () => {
  framePhone('Speak');
  const x = 16;
  const w = 358;
  textarea(x, 80, w, 132, 'Script', SCRIPT_TOKENS, { size: 14, lh: 24 });
  text(x + w - 10, 206, '103 / 4096', { size: 12, anchor: 'end', fill: C.g5 });
  voiceButton(x, 224, w, 'Harper', 'EN · F', { h: 44 });
  input(x, 280, w, null, INSTR, { h: 44 });
  toggle(x, 345, 'Pause marks', true);
  seg(x + 172, 336, ['1', '2', '3', '4'], 2, { h: 36, pad: 24 });
  button(x, 386, 'Generate', { primary: true, w, h: 44 });
  text(x, 460, 'Takes', { size: 18 });
  takeCard(x, 472, w, {
    label: 'C', wer: 'WER 0.0%', dur: '6.2 s', ttfa: '0.12 s', seed: 305, star: true,
    heard: ["Okay, here's the plan: we leave at seven…"],
  });
  thenStrip(x, 586, w, THEN.speech);
  marker(352, 62, 1);
  marker(352, 388, 2);
  marker(352, 476, 3);
  marker(352, 744, 4);
  legend([
    'One column; header shows the mark and the workspace.',
    'Touch targets ≥44 px; inputs use 16 px text.',
    'Takes sit below the controls.',
    'Mini transport (48 px) above the tab bar.',
  ]);
});

screen('P2-phone-converse', 'Phone: Converse', 'phone', () => {
  framePhone('Converse');
  para(16, 84, 358, 'You said: Drift! I like Drift.', { size: 14, fill: C.g5 });
  para(16, 110, 358, "Drift is a great pick. It's short and calm, and…", { size: 14 });
  const cx = 195;
  const cy = 300;
  circle(cx, cy, 117, { fill: C.g1, stroke: C.g3 });
  circle(cx, cy, 96, { fill: C.g2, stroke: C.g3, dashed: true });
  circle(cx, cy, 74, { fill: C.g3, stroke: false });
  text(cx, 456, 'Speaking', { size: 24, anchor: 'middle' });
  const modes = ['Hands-free', 'Hold to talk', 'Type'];
  seg(cx - segW(modes) / 2, 474, modes, 0, { h: 32 });
  circle(cx, 570, 36, { fill: C.w });
  text(cx, 575, 'Mic', { size: 14, weight: 700, anchor: 'middle' });
  icon(16, 680, '+');
  input(48, 670, 260, null, 'Type a message', { ph: true, h: 44 });
  button(318, 670, 'Send', { h: 44, w: 56 });
  marker(352, 84, 1);
  marker(330, 186, 2);
  marker(260, 552, 3);
  legend([
    'The latest turns stay readable above the Orb.',
    'Orb 60% of the width, centered; state label below.',
    '72 px mic button; composer stays visible.',
  ]);
});

screen('P3-phone-interpreter', 'Phone: Interpreter face to face', 'phone', () => {
  framePhone('Converse', { title: 'Interpreter', noStatus: true });
  toggle(230, 19, 'Face to face', true, { size: 12 });
  const half = (y, lang, msgs, talk) => {
    rect(8, y, 374, 330, { fill: C.w });
    input(20, y + 30, 128, 'Language', lang, { select: true, h: 36 });
    seg(158, y + 32, ['My voice', 'Voice ▾', 'Default'], 0, { h: 32, pad: 14 });
    msgs.forEach((m, i) => {
      const my = y + 84 + i * 58;
      rect(20, my, 350, 50, { fill: m[0] === 'You said' ? C.g1 : C.w });
      text(32, my + 18, m[0], { size: 12, weight: 700, fill: C.g5 });
      text(32, my + 38, m[1], { size: 14, maxW: 326 });
    });
    circle(195, y + 272, 36, { fill: talk ? C.g3 : C.g1 });
    text(195, y + 276, talk ? 'Listening' : 'Talk', { size: 12, weight: 700, anchor: 'middle' });
  };
  group('rotate(180 195 228)', () => {
    half(64, 'Spanish', [['Translated', 'Está a dos calles, a la izquierda.'], ['You said', '¿Dónde está la estación?']], false);
  });
  half(402, 'English', [['Translated', 'Where is the train station?'], ['You said', "It's two blocks down, on the left."]], true);
  marker(352, 70, 1);
  marker(352, 408, 2);
  marker(250, 656, 3);
  legend([
    'Top half rotated 180° for the person opposite.',
    'Each half: language, voice mode, messages in its language.',
    'Tap your side to talk; either button stops playback.',
  ]);
});

screen('P4-phone-shelf', 'Phone: shelf with a long-press menu', 'phone', () => {
  framePhone('Shelf');
  input(16, 68, 358, null, 'Search clips, transcripts, prompts', { ph: true, h: 40 });
  seg(16, 118, ['Recent', 'Lineage'], 0, { h: 32 });
  shelfChips(16, 160, 358);
  CLIPS.slice(0, 4).forEach((c, i) => clipCard(16, 224 + i * 100, 358, c, { fill: i === 3 ? C.g2 : C.w }));
  backdrop();
  overlay(() => {
    rect(0, 324, 390, 520, { rx: 16, fill: C.w });
    rect(175, 332, 40, 4, { rx: 2, fill: C.g3, stroke: false });
    text(20, 366, 'Team sync', { size: 18 });
    text(370, 366, 'Upload · 4:12', { size: 12, anchor: 'end', fill: C.g5 });
    const rows = ['Play', 'Download WAV', 'Rename', 'Open', ...CLIP_INSTR.slice(0, 7)];
    rows.forEach((l, i) => {
      const ry = 380 + i * 40;
      line(20, ry, 370, ry, { stroke: C.g2 });
      text(20, ry + 26, l, { size: 14 });
    });
    text(195, 834, 'Scroll for Match delivery … Re-speak, Recipes, Delete', { size: 12, anchor: 'middle', fill: C.g5 });
  });
  marker(352, 124, 1);
  marker(352, 330, 2);
  legend([
    '#/shelf full screen: search, Recent | Lineage, filters.',
    'Long-press a card: its menu as a sheet (44 px rows), the same items as desktop.',
  ]);
});

screen('P5-phone-more', 'Phone: More sheet', 'phone', () => {
  framePhone('More');
  textarea(16, 80, 358, 132, 'Script', SCRIPT_TOKENS, { size: 14, lh: 24 });
  voiceButton(16, 224, 358, 'Harper', 'EN · F', { h: 44 });
  backdrop(788);
  overlay(() => {
    rect(0, 436, 390, 352, { rx: 16, fill: C.w });
    rect(175, 444, 40, 4, { rx: 2, fill: C.g3, stroke: false });
    text(20, 480, 'More', { size: 18 });
    [['Dialogue', 'Dg'], ['Sound', 'Sn'], ['Text', 'Tx'], ['Voices', 'Vo'], ['Settings', 'St']].forEach(([l, ic], i) => {
      const ry = 496 + i * 56;
      line(20, ry, 370, ry, { stroke: C.g2 });
      icon(20, ry + 18, ic);
      text(52, ry + 33, l, { size: 14 });
      text(370, ry + 33, '›', { size: 18, anchor: 'end', fill: C.g5 });
    });
  });
  marker(352, 454, 1);
  legend(['More: Dialogue, Sound, Text, Voices, Settings. The tab bar stays visible.']);
});

// ── build ─────────────────────────────────────────────────────────────────────────────────────
function build(sc) {
  begin(sc.size);
  sc.draw();
  checkLayout();
  renderLegend();
  const H = S.h + LEGEND_H;
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${S.w}" height="${H}" viewBox="0 0 ${S.w} ${H}" font-family="sans-serif">`,
    `<rect x="0" y="0" width="${S.w}" height="${H}" fill="${C.w}"/>`,
    ...S.parts,
    `<rect x="0.5" y="0.5" width="${S.w - 1}" height="${H - 1}" fill="none" stroke="${C.g5}"/>`,
    '</svg>',
    '',
  ].join('\n');
  writeFileSync(join(OUT, `${sc.file}.svg`), svg);
  return S.warn;
}

let warnings = 0;
for (const sc of SCREENS) {
  const w = build(sc);
  for (const m of w) console.log(`${sc.file}: ${m}`);
  warnings += w.length;
}
const keep = new Set(SCREENS.map((s) => `${s.file}.svg`));
for (const f of readdirSync(OUT)) if (f.endsWith('.svg') && !keep.has(f)) unlinkSync(join(OUT, f));

const figures = SCREENS.map((s) => `<figure><img src="${s.file}.svg" alt="${esc(s.file.split('-')[0])} ${esc(s.title)}"><figcaption>${esc(s.file.split('-')[0])} ${esc(s.title)}</figcaption></figure>`);
writeFileSync(
  join(OUT, 'index.html'),
  [
    '<!doctype html>',
    '<html lang="en">',
    '<meta charset="utf-8">',
    '<title>Zonos3 Studio wireframes</title>',
    '<style>img{width:100%;border:1px solid #ccc}</style>',
    '<body>',
    '<h1>Zonos3 Studio wireframes</h1>',
    '<main style="display:grid;grid-template-columns:1fr 1fr;gap:24px">',
    ...figures,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n'),
);
console.log(`${SCREENS.length} screens written to ${OUT} · ${warnings} warning(s)`);
process.exit(warnings ? 1 : 0);
