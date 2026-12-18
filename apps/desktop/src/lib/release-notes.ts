/**
 * Release notes bundled with the app: `src/assets/release-notes.json`, generated from CHANGELOG.md and
 * CHANGELOG.fr.md by `scripts/version.sh` (never edited by hand; `version.sh check` fails when it is stale).
 */
import data from '@/assets/release-notes.json';

export type NoteKind = 'added' | 'changed' | 'deprecated' | 'removed' | 'fixed' | 'security';

export interface NoteGroup {
  kind: NoteKind;
  items: string[];
}

export interface ReleaseNotes {
  version: string;
  date: string | null;
  groups: NoteGroup[];
}

interface RawRelease {
  version: string;
  date: string | null;
  en: NoteGroup[];
  fr: NoteGroup[];
}

const RELEASES = (data as { releases: RawRelease[] }).releases;

/** The notes of one version in `lang` (English when that language has none); null when there are none. */
export function releaseNotesFor(version: string, lang: string, releases: readonly RawRelease[] = RELEASES): ReleaseNotes | null {
  const r = releases.find((x) => x.version === version);
  if (!r) return null;
  const own = lang === 'fr' ? r.fr : r.en;
  const groups = own.length > 0 ? own : r.en;
  return groups.length > 0 ? { version: r.version, date: r.date, groups } : null;
}

export const NOTE_KIND_ORDER: readonly NoteKind[] = ['added', 'changed', 'fixed', 'deprecated', 'removed', 'security'];
