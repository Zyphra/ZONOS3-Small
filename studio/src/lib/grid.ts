/** Delivery grid: one or two named delivery dimensions; every cell is a take with combined instructions. */

export type DimName = 'Pace' | 'Energy' | 'Emotion' | 'Volume';

export interface DimValue {
  label: string;
  /** Instruction sentence this value adds ('' adds nothing). */
  text: string;
}

export interface Dim {
  name: DimName;
  values: DimValue[];
}

export const DIMENSIONS: Dim[] = [
  {
    name: 'Pace',
    values: [
      { label: 'slow', text: 'Slow pace.' },
      { label: 'natural', text: '' },
      { label: 'fast', text: 'Fast pace.' },
    ],
  },
  {
    name: 'Energy',
    values: [
      { label: 'calm', text: 'Calm, low energy.' },
      { label: 'neutral', text: '' },
      { label: 'excited', text: 'Excited, high energy.' },
    ],
  },
  {
    name: 'Emotion',
    values: [
      { label: 'warm', text: 'Warm and kind.' },
      { label: 'serious', text: 'Serious and grave.' },
      { label: 'playful', text: 'Playful and teasing.' },
    ],
  },
  {
    name: 'Volume',
    values: [
      { label: 'whisper', text: 'Whispering.' },
      { label: 'normal', text: '' },
      { label: 'projected', text: 'Projecting, as if to a room.' },
    ],
  },
];

export const dimension = (name: DimName): Dim => DIMENSIONS.find((d) => d.name === name) ?? DIMENSIONS[0];

export interface GridCell {
  instructions: string;
  /** [A value, B value?] */
  labels: [string, string?];
  /** Column (A) and row (B) index. */
  col: number;
  row: number;
}

/** Cells in row-major order: B values down (one row without B), A values across. */
export function gridCells(base: string, a: Dim, b?: Dim): GridCell[] {
  const rows = b ? b.values : [null];
  const out: GridCell[] = [];
  rows.forEach((bv, row) => {
    a.values.forEach((av, col) => {
      const instructions = [base.trim(), av.text, bv?.text ?? ''].filter(Boolean).join(' ');
      out.push({ instructions, labels: bv ? [av.label, bv.label] : [av.label], col, row });
    });
  });
  return out;
}
