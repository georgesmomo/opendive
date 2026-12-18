import { describe, expect, it } from 'vitest';
import { releaseNotesFor } from './release-notes';
import { compareVersions, updateDecision } from './update-notice';

describe('compareVersions', () => {
  it('orders numerically, not alphabetically', () => {
    expect(compareVersions('0.10.0', '0.9.0')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.10.0')).toBe(-1);
  });
  it('puts a pre-release before its release, and refuses what is not a version', () => {
    expect(compareVersions('0.3.0-rc.1', '0.3.0')).toBe(-1);
    expect(compareVersions('0.3.0', '0.3.0-rc.1')).toBe(1);
    expect(compareVersions('nope', '0.3.0')).toBeNull();
  });
});

describe('updateDecision', () => {
  it('says nothing when the version did not change', () => {
    expect(updateDecision('0.2.0', '0.2.0', true)).toBe('none');
    expect(updateDecision('0.2.0', '0.2.0', false)).toBe('none');
  });
  it('announces a newer version, once the profile knows an older one', () => {
    expect(updateDecision('0.1.0', '0.2.0', true)).toBe('announce');
    expect(updateDecision('0.2.0', '0.2.1', false)).toBe('announce');
    expect(updateDecision('0.9.0', '0.10.0', true)).toBe('announce');
  });
  it('treats a finished profile without a record as coming from 0.1.x: announce', () => {
    expect(updateDecision('', '0.2.0', true)).toBe('announce');
  });
  it('records silently on a first run, a downgrade or garbage', () => {
    expect(updateDecision('', '0.2.0', false)).toBe('record');
    expect(updateDecision('0.3.0', '0.2.0', true)).toBe('record');
    expect(updateDecision('banana', '0.2.0', true)).toBe('record');
  });
});

describe('bundled release notes', () => {
  const version = __OPENDIVE_VERSION__;
  it('exist for the running version in English and in French', () => {
    const en = releaseNotesFor(version, 'en');
    const fr = releaseNotesFor(version, 'fr');
    expect(en, 'notes for the current version: run scripts/version.sh notes').not.toBeNull();
    expect(fr).not.toBeNull();
    expect(en!.groups.length).toBeGreaterThan(0);
    expect(fr!.groups[0]!.items[0]).not.toBe(en!.groups[0]!.items[0]);
    expect(en!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
  it('fall back to English for a language without notes, and to null for an unknown version', () => {
    const releases = [{ version: '9.9.9', date: null, en: [{ kind: 'added' as const, items: ['x'] }], fr: [] }];
    expect(releaseNotesFor('9.9.9', 'fr', releases)?.groups[0]?.items).toEqual(['x']);
    expect(releaseNotesFor('1.2.3', 'en', releases)).toBeNull();
  });
});
