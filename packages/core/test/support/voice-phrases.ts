/// <reference types="node" />
/**
 * Node-side loader of the spoken command words (`apps/desktop/src/locales/<lang>/voice.json`), the
 * same files the desktop app registers at start-up: for the core tests (vitest setup) and the
 * offline benches (e2e/lib/*-bench.ts).
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { registerVoicePhrases, type VoicePhraseFile } from '../../src/voice/phrases';

const LOCALES = fileURLToPath(new URL('../../../../apps/desktop/src/locales/', import.meta.url));

export function registerVoicePhrasesFromLocales(): string[] {
  const langs: string[] = [];
  for (const lang of readdirSync(LOCALES)) {
    const f = `${LOCALES}${lang}/voice.json`;
    if (!existsSync(f)) continue;
    registerVoicePhrases(lang, JSON.parse(readFileSync(f, 'utf8')) as VoicePhraseFile);
    langs.push(lang);
  }
  return langs;
}
