/** Languages offered for translation and the Interpreter; the English name is what the server receives. */
import roster from '../data/starter-voices.json';

export const LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'German',
  'Italian',
  'Portuguese',
  'Dutch',
  'Polish',
  'Russian',
  'Ukrainian',
  'Turkish',
  'Arabic',
  'Hebrew',
  'Hindi',
  'Bengali',
  'Urdu',
  'Chinese',
  'Japanese',
  'Korean',
  'Vietnamese',
  'Thai',
  'Indonesian',
  'Malay',
  'Filipino',
  'Swahili',
  'Greek',
  'Czech',
  'Swedish',
  'Norwegian',
  'Danish',
  'Finnish',
  'Hungarian',
  'Romanian',
] as const;

export type Language = (typeof LANGUAGES)[number];

/** The roster language code for an English language name (Bengali and Swahili have none). */
export function rosterCode(language: string): string | undefined {
  const langs = roster.languages as Record<string, { name: string; native: string }>;
  return Object.keys(langs).find((code) => langs[code].name === language);
}
