import { describe, expect, test, vi } from 'vitest';
import { chat, transcribe, type ChatMessage } from './api/text';
import { wavBlob } from './audio/wav';
import { ACTIONS_QUESTION, SUMMARY_QUESTION } from './flows/notes';
import { BUILTIN_RECIPES, runRecipe } from './recipes';
import { createClip, getClipMeta } from './store/clips.svelte';
import type * as Text from './api/text';

vi.mock('./api/text', async (importOriginal) => ({
  ...(await importOriginal<typeof Text>()),
  transcribe: vi.fn(async () => ({ text: '[speaker:1]We ship Thursday. [speaker:2]I will update the notes.' })),
  chat: vi.fn(async (messages: ChatMessage[]) => {
    const parts = messages[0].content;
    const q = Array.isArray(parts) ? parts.find((p) => p.type === 'text') : undefined;
    return { text: q && q.type === 'text' && q.text === SUMMARY_QUESTION ? '- Ship Thursday' : '- Update the notes' };
  }),
}));

describe('meeting-notes recipe', () => {
  test('makes transcript, summary and actions notes, each recording the recipe', async () => {
    const pcm = new Float32Array(16000).fill(0.1);
    const c = await createClip({ kind: 'upload', blob: wavBlob(pcm, 16000), pcm, sr: 16000, provenance: { route: 'upload', params: {} } });
    const recipe = BUILTIN_RECIPES.find((r) => r.id === 'meeting-notes')!;
    const out = await runRecipe(recipe, c.id);
    expect(out.map((r) => r.kind)).toEqual(['note', 'note', 'note']);

    const notes = getClipMeta(c.id)!.notes;
    expect(notes.map((n) => n.kind)).toEqual(['transcript', 'summary', 'actions']);
    expect(notes.map((n) => n.text)).toEqual(['[speaker:1]We ship Thursday. [speaker:2]I will update the notes.', '- Ship Thursday', '- Update the notes']);
    expect(notes[1].question).toBe(SUMMARY_QUESTION);
    expect(notes[2].question).toBe(ACTIONS_QUESTION);
    for (const n of notes) expect(n.params.recipe).toMatchObject({ id: 'meeting-notes' });

    expect(vi.mocked(transcribe).mock.calls[0][1]).toMatchObject({ speakerLabels: true });
    const [messages, opts] = vi.mocked(chat).mock.calls[0];
    expect(opts).toMatchObject({ maxTokens: 300, sampling: { temperature: 0 } });
    expect(Array.isArray(messages[0].content) && messages[0].content[0].type).toBe('input_audio');
  });
});
