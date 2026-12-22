import { fireEvent, render, screen } from '@testing-library/svelte';
import { expect, test } from 'vitest';
import VariationControl from './VariationControl.svelte';

test('moved sliders show Custom with no preset selected; picking a preset clears them', async () => {
  render(VariationControl, { variation: 'custom', sampling: { temperature: 0.9, top_k: 40 } });

  expect(screen.getByTestId('variation-custom').textContent).toBe('Custom');
  for (const r of screen.getAllByRole('radio')) expect(r.getAttribute('aria-checked')).toBe('false');
  expect(screen.getByText('T 0.9 · k 40')).toBeTruthy();

  await fireEvent.click(screen.getByRole('radio', { name: 'Steady' }));

  expect(screen.queryByTestId('variation-custom')).toBeNull();
  expect(screen.getByRole('radio', { name: 'Steady' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText('T 0.6 · p 0.6')).toBeTruthy();
});

test('Balanced shows the server defaults', () => {
  render(VariationControl, { variation: 'balanced', sampling: {} });
  expect(screen.getByRole('radio', { name: 'Balanced' }).getAttribute('aria-checked')).toBe('true');
  expect(screen.getByText('server default · T 0.75 · p 0.69')).toBeTruthy();
});
