/** Every route of the studio, its nav entry (label, icon, modality hue) and its component. */
import type { Component } from 'svelte';
import { AudioLines, AudioWaveform, Contact, Ear, MessagesSquare, PenLine, Speech } from '@lucide/svelte';
import ClipDetail from '../workspaces/ClipDetail.svelte';
import Converse from '../workspaces/Converse.svelte';
import Dialogue from '../workspaces/Dialogue.svelte';
import Interpreter from '../workspaces/Interpreter.svelte';
import Listen from '../workspaces/Listen.svelte';
import Settings from '../workspaces/Settings.svelte';
import ShelfPage from '../workspaces/ShelfPage.svelte';
import Sound from '../workspaces/Sound.svelte';
import Speak from '../workspaces/Speak.svelte';
import Text from '../workspaces/Text.svelte';
import Voices from '../workspaces/Voices.svelte';

export type Hue = 'speech' | 'listen' | 'sound' | 'textgen' | 'voice' | 'live' | 'media';

export interface NavItem {
  /** Route name the item activates for (also matches `<name>-*` sub-routes). */
  route: string;
  path: string;
  label: string;
  icon: Component<{ size?: number; strokeWidth?: number }>;
  hue: Hue;
  /** `g` + key jumps here. */
  key: string;
}

export interface RouteDef {
  name: string;
  pattern: string;
  /** The nav item this route lights up. */
  nav?: string;
  component: Component<Record<string, never>>;
}

export const NAV: NavItem[] = [
  { route: 'speak', path: '/speak', label: 'Speak', icon: Speech, hue: 'speech', key: 's' },
  { route: 'dialogue', path: '/dialogue', label: 'Dialogue', icon: MessagesSquare, hue: 'speech', key: 'd' },
  { route: 'converse', path: '/converse', label: 'Converse', icon: AudioLines, hue: 'live', key: 'c' },
  { route: 'listen', path: '/listen', label: 'Listen', icon: Ear, hue: 'listen', key: 'l' },
  { route: 'sound', path: '/sound', label: 'Sound', icon: AudioWaveform, hue: 'sound', key: 'o' },
  { route: 'text', path: '/text', label: 'Text', icon: PenLine, hue: 'textgen', key: 't' },
  { route: 'voices', path: '/voices', label: 'Voices', icon: Contact, hue: 'voice', key: 'v' },
];

export const ROUTES: RouteDef[] = [
  { name: 'speak', pattern: '/speak', nav: 'speak', component: Speak },
  { name: 'dialogue', pattern: '/dialogue', nav: 'dialogue', component: Dialogue },
  { name: 'dialogue', pattern: '/dialogue/:docId', nav: 'dialogue', component: Dialogue },
  { name: 'interpreter', pattern: '/converse/interpreter', nav: 'converse', component: Interpreter },
  { name: 'converse', pattern: '/converse', nav: 'converse', component: Converse },
  { name: 'listen', pattern: '/listen', nav: 'listen', component: Listen },
  { name: 'listen', pattern: '/listen/:clipId', nav: 'listen', component: Listen },
  { name: 'sound', pattern: '/sound', nav: 'sound', component: Sound },
  { name: 'text', pattern: '/text', nav: 'text', component: Text },
  { name: 'voices', pattern: '/voices', nav: 'voices', component: Voices },
  { name: 'clip', pattern: '/clip/:clipId', component: ClipDetail },
  { name: 'settings', pattern: '/settings', component: Settings },
  { name: 'shelf', pattern: '/shelf', component: ShelfPage },
];

export function routeDef(name: string): RouteDef {
  return ROUTES.find((r) => r.name === name) ?? ROUTES[0];
}
