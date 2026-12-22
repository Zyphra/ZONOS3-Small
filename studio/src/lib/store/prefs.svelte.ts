/**
 * Device preferences, persisted as JSON in localStorage['zs.prefs']. The theme is also mirrored to
 * localStorage['zs.theme'], which index.html reads before first paint.
 */
import type { VoiceRef } from '../api/voice-ref';

export type Theme = 'system' | 'dark' | 'light';
export type ConverseMode = 'hands-free' | 'hold' | 'type';

export interface ConversePrefs {
  /** null: the default assistant voice (`defaultVoice('harper')`). */
  voice: VoiceRef | null;
  style: string;
  maxTokens: number;
  interrupt: boolean;
  sensitivity: number;
  redemptionMs: number;
  textOnly: boolean;
  mode: ConverseMode;
}

export interface Prefs {
  theme: Theme;
  shelfOpen: boolean;
  autoplay: boolean;
  checkTakes: boolean;
  saveConversationAudio: boolean;
  lastLanguage: string;
  shelfView: 'recent' | 'lineage';
  /** Wave | Spectrum choice per surface (true = Spectrum). */
  spectrum: Record<string, boolean>;
  headphonesHintShown: boolean;
  converse: ConversePrefs;
  /** faceToFace null: the layout default (on for phone, off for desktop). */
  interpreter: { faceToFace: boolean | null };
}

const KEY = 'zs.prefs';
const THEME_KEY = 'zs.theme';
const THEME_COLOR = { dark: '#0a0a0a', light: '#f4f4f2' } as const;

function defaults(): Prefs {
  return {
    theme: 'system',
    shelfOpen: typeof window !== 'undefined' && window.innerWidth >= 1280,
    autoplay: true,
    checkTakes: true,
    saveConversationAudio: true,
    lastLanguage: 'French',
    shelfView: 'recent',
    spectrum: {},
    headphonesHintShown: false,
    converse: {
      voice: null,
      style: '',
      maxTokens: 200,
      interrupt: true,
      sensitivity: 0.5,
      redemptionMs: 600,
      textOnly: false,
      mode: 'hands-free',
    },
    interpreter: { faceToFace: null },
  };
}

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
}

function load(): Prefs {
  const base = defaults();
  const stored = readJson(KEY);
  const s = stored && typeof stored === 'object' ? (stored as Partial<Prefs>) : {};
  const theme = (() => {
    try {
      return localStorage.getItem(THEME_KEY);
    } catch {
      return null;
    }
  })();
  return {
    ...base,
    ...s,
    theme: theme === 'dark' || theme === 'light' || theme === 'system' ? theme : (s.theme ?? base.theme),
    spectrum: { ...base.spectrum, ...s.spectrum },
    converse: { ...base.converse, ...s.converse },
    interpreter: { ...base.interpreter, ...s.interpreter },
  };
}

export const prefs = $state<Prefs>(load());

/** 'dark' or 'light': the stored theme with 'system' resolved through prefers-color-scheme. */
export function resolvedTheme(theme: Theme = prefs.theme): 'dark' | 'light' {
  if (theme !== 'system') return theme;
  return matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme(): void {
  const t = resolvedTheme();
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[t]);
}

export function setTheme(t: Theme): void {
  prefs.theme = t;
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    // Storage disabled: the choice lasts for this page.
  }
  applyTheme();
}

if (typeof window !== 'undefined') {
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => {
    if (prefs.theme === 'system') applyTheme();
  });
  $effect.root(() => {
    $effect(() => {
      const json = JSON.stringify(prefs);
      try {
        localStorage.setItem(KEY, json);
      } catch {
        // Storage full or disabled: prefs last for this page.
      }
    });
  });
}
