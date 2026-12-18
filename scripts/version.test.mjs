// Self-test of scripts/version.mjs: `scripts/version.sh selftest` or `node --test scripts/`.
// Every test builds a throw-away repository in the OS temp dir; nothing here touches the real tree.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  NOTES_FILE,
  TARGETS,
  bumpVersion,
  buildNotes,
  isSemver,
  main,
  parseGroups,
  parseSections,
  problems,
  promoteUnreleased,
  readVersion,
  sectionText,
  setVersion,
  workspaceCrates,
} from './version.mjs';

const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
};
const get = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const CHANGELOG_EN = `# Changelog

## [Unreleased]

### Added

- New thing with \`code\` and **bold**.
  Second line of the same bullet.

### Fixed

- A bug.

## [0.1.0] - 2026-01-01

### Added

- First release.

[Unreleased]: https://example.org/o/r/compare/v0.1.0...HEAD
[0.1.0]: https://example.org/o/r/releases/tag/v0.1.0
`;
const CHANGELOG_FR = `# Journal

## [Unreleased]

### Ajouté

- Nouveauté avec \`code\`.

### Corrigé

- Un bogue.

## [0.1.0] - 2026-01-01

### Ajouté

- Première version.

[Unreleased]: https://example.org/o/r/compare/v0.1.0...HEAD
[0.1.0]: https://example.org/o/r/releases/tag/v0.1.0
`;

/** A minimal repository with every kind of manifest, at 0.1.0. */
function fixture(version = '0.1.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'od-version-'));
  put(root, 'VERSION', `${version}\n`);
  const pkg = (name) => `{\n  "name": "${name}",\n  "private": true,\n  "version": "${version}",\n  "dependencies": {\n    "left-pad": "1.0.0"\n  }\n}\n`;
  put(root, 'package.json', pkg('opendive'));
  put(root, 'apps/desktop/package.json', pkg('@opendive/desktop'));
  put(root, 'packages/core/package.json', pkg('@opendive/core'));
  put(root, 'npm/opendive/package.json', pkg('opendive-launcher'));
  put(root, 'apps/desktop/src-tauri/tauri.conf.json', `{\n  "productName": "OpenDive",\n  "version": "${version}",\n  "bundle": { "resources": { "a": "b" } }\n}\n`);
  put(root, 'Cargo.toml', `[workspace]\nmembers = ["apps/desktop/src-tauri", "crates/*"]\n\n[workspace.package]\nversion = "${version}"\nedition = "2024"\n\n[workspace.dependencies]\nserde = "1"\n`);
  put(root, 'apps/desktop/src-tauri/Cargo.toml', `[package]\nname = "opendive"\nversion.workspace = true\n\n[dependencies]\nserde = "1"\n`);
  put(root, 'crates/od-a/Cargo.toml', `[package]\nname = "od-a"\nversion.workspace = true\n`);
  put(root, 'crates/od-own/Cargo.toml', `[package]\nname = "od-own"\nversion = "9.9.9"\n`);
  put(
    root,
    'Cargo.lock',
    `version = 4\n\n[[package]]\nname = "od-a"\nversion = "${version}"\n\n[[package]]\nname = "od-own"\nversion = "9.9.9"\n\n[[package]]\nname = "opendive"\nversion = "${version}"\ndependencies = [\n "od-a",\n]\n\n[[package]]\nname = "serde"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`,
  );
  const lockPkgs = {
    '': { name: 'opendive', version, license: 'MIT' },
    'apps/desktop': { name: '@opendive/desktop', version },
    'packages/core': { name: '@opendive/core', version },
    'node_modules/left-pad': { version },
  };
  put(root, 'package-lock.json', `${JSON.stringify({ name: 'opendive', version, lockfileVersion: 3, requires: true, packages: lockPkgs }, null, 2)}\n`);
  put(root, 'packages/core/src/index.ts', `export * from './x';\n\nexport const CORE_VERSION = '${version}';\n`);
  put(root, 'CHANGELOG.md', CHANGELOG_EN);
  put(root, 'CHANGELOG.fr.md', CHANGELOG_FR);
  return root;
}

const cleanup = (root) => fs.rmSync(root, { recursive: true, force: true });
const capture = () => {
  const lines = { out: [], err: [] };
  return { lines, io: { out: (s) => lines.out.push(s), err: (s) => lines.err.push(s) } };
};

test('semver parsing and bump arithmetic', () => {
  assert.ok(isSemver('0.2.0') && isSemver('10.20.30') && isSemver('1.0.0-rc.1'));
  for (const bad of ['1.2', 'v1.2.3', '1.2.3.4', '01.2.3', '1.2.x', '', '1.2.3-']) assert.ok(!isSemver(bad), bad);
  assert.equal(bumpVersion('0.1.0', 'patch'), '0.1.1');
  assert.equal(bumpVersion('0.1.9', 'minor'), '0.2.0');
  assert.equal(bumpVersion('1.4.2', 'major'), '2.0.0');
  assert.equal(bumpVersion('0.3.0-rc.1', 'patch'), '0.3.0', 'patch releases a pre-release');
  assert.throws(() => bumpVersion('1.0.0', 'huge'), /unknown bump/);
  assert.throws(() => bumpVersion('nope', 'patch'), /not a valid version/);
});

test('a fresh fixture agrees everywhere; only the generated release notes are missing', () => {
  const root = fixture();
  try {
    assert.equal(readVersion(root), '0.1.0');
    const found = problems(root);
    assert.equal(found.length, 1, found.join('\n'));
    assert.match(found[0], /release-notes\.json is missing/);
  } finally {
    cleanup(root);
  }
});

test('set writes every manifest, only the workspace crates in Cargo.lock, and promotes both changelogs', () => {
  const root = fixture();
  try {
    const changed = setVersion(root, '0.2.0', { date: '2026-12-18' });
    for (const t of TARGETS) assert.ok(changed.includes(t.id), `${t.id} not updated`);
    assert.equal(get(root, 'VERSION'), '0.2.0\n');
    assert.match(get(root, 'package.json'), /"version": "0\.2\.0"/);
    assert.match(get(root, 'package.json'), /"left-pad": "1\.0\.0"/, 'dependencies are untouched');
    assert.match(get(root, 'apps/desktop/src-tauri/tauri.conf.json'), /"version": "0\.2\.0"/);
    assert.match(get(root, 'Cargo.toml'), /\[workspace\.package\]\nversion = "0\.2\.0"/);
    const lock = get(root, 'Cargo.lock');
    assert.match(lock, /name = "od-a"\nversion = "0\.2\.0"/);
    assert.match(lock, /name = "opendive"\nversion = "0\.2\.0"/);
    assert.match(lock, /name = "od-own"\nversion = "9\.9\.9"/, 'a crate with its own version is left alone');
    assert.match(lock, /name = "serde"\nversion = "0\.1\.0"\nsource/, 'a registry crate is never touched');
    const pl = JSON.parse(get(root, 'package-lock.json'));
    assert.equal(pl.version, '0.2.0');
    assert.equal(pl.packages[''].version, '0.2.0');
    assert.equal(pl.packages['apps/desktop'].version, '0.2.0');
    assert.equal(pl.packages['node_modules/left-pad'].version, '0.1.0', 'node_modules entries are never touched');
    assert.match(get(root, 'packages/core/src/index.ts'), /CORE_VERSION = '0\.2\.0'/);

    const en = get(root, 'CHANGELOG.md');
    assert.match(en, /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2026-12-18\n\n### Added\n\n- New thing/);
    assert.match(en, /\[Unreleased\]: https:\/\/example\.org\/o\/r\/compare\/v0\.2\.0\.\.\.HEAD\n\[0\.2\.0\]: https:\/\/example\.org\/o\/r\/compare\/v0\.1\.0\.\.\.v0\.2\.0\n\[0\.1\.0\]:/);
    assert.match(get(root, 'CHANGELOG.fr.md'), /## \[0\.2\.0\] - 2026-12-18\n\n### Ajouté/);
    assert.deepEqual(problems(root), []);
  } finally {
    cleanup(root);
  }
});

test('set is idempotent and heals a drifted manifest', () => {
  const root = fixture();
  try {
    setVersion(root, '0.2.0', { date: '2026-12-18' });
    assert.deepEqual(setVersion(root, '0.2.0', { date: '2026-12-19' }), [], 'second run changes nothing');
    put(root, 'apps/desktop/package.json', get(root, 'apps/desktop/package.json').replace('0.2.0', '0.1.5'));
    const found = problems(root);
    assert.equal(found.length, 1);
    assert.match(found[0], /apps\/desktop\/package\.json is 0\.1\.5, VERSION is 0\.2\.0/);
    assert.deepEqual(setVersion(root, '0.2.0'), ['apps/desktop/package.json']);
    assert.deepEqual(problems(root), []);
  } finally {
    cleanup(root);
  }
});

test('check reports every kind of disagreement', () => {
  const root = fixture();
  try {
    setVersion(root, '0.2.0', { date: '2026-12-18' });
    put(root, 'Cargo.toml', get(root, 'Cargo.toml').replace('version = "0.2.0"', 'version = "0.1.0"'));
    put(root, 'Cargo.lock', get(root, 'Cargo.lock').replace('name = "od-a"\nversion = "0.2.0"', 'name = "od-a"\nversion = "0.0.9"'));
    put(root, 'packages/core/src/index.ts', "export const CORE_VERSION = '0.0.1';\n");
    const pl = JSON.parse(get(root, 'package-lock.json'));
    pl.packages['packages/core'].version = '0.1.0';
    put(root, 'package-lock.json', `${JSON.stringify(pl, null, 2)}\n`);
    const found = problems(root);
    assert.ok(found.some((p) => p.startsWith('Cargo.toml [workspace.package] is 0.1.0')), found.join('\n'));
    assert.ok(found.some((p) => p.startsWith('Cargo.lock od-a is 0.0.9')));
    assert.ok(found.some((p) => p.includes('CORE_VERSION is 0.0.1')));
    assert.ok(found.some((p) => p.includes('package-lock.json packages["packages/core"] is 0.1.0')));
    // the tag of a release must match too
    assert.ok(problems(root, { tag: 'v0.3.0' }).some((p) => p.includes('tag v0.3.0 does not match VERSION 0.2.0')));
    assert.ok(!problems(root, { tag: 'v0.2.0' }).some((p) => p.includes('tag')));
  } finally {
    cleanup(root);
  }
});

test('check notices a missing or empty changelog section and stale release notes', () => {
  const root = fixture();
  try {
    setVersion(root, '0.2.0', { date: '2026-12-18' });
    assert.deepEqual(problems(root), []);
    put(root, 'CHANGELOG.fr.md', get(root, 'CHANGELOG.fr.md').replace(/## \[0\.2\.0\][\s\S]*?(?=## \[0\.1\.0\])/, ''));
    assert.ok(problems(root).some((p) => p.includes('CHANGELOG.fr.md has no section for 0.2.0')));
    put(root, 'CHANGELOG.fr.md', CHANGELOG_FR);
    setVersion(root, '0.2.0'); // sections for 0.2.0 re-promoted from the pristine French file
    assert.deepEqual(problems(root), []);
    put(root, NOTES_FILE, '{}\n');
    assert.ok(problems(root).some((p) => p.includes('out of date with the changelogs')));
  } finally {
    cleanup(root);
  }
});

test('an empty [Unreleased] yields a placeholder that check refuses', () => {
  const root = fixture();
  try {
    put(root, 'CHANGELOG.md', CHANGELOG_EN.replace(/## \[Unreleased\][\s\S]*?(?=## \[0\.1\.0\])/, '## [Unreleased]\n\n'));
    const logged = [];
    setVersion(root, '0.1.1', { date: '2026-12-18', log: (s) => logged.push(s) });
    assert.ok(logged.some((l) => l.includes('was empty')));
    assert.ok(problems(root).some((p) => p.includes('still has the TODO placeholder')));
  } finally {
    cleanup(root);
  }
});

test('release notes: groups, plain text, newest first, English and French in step', () => {
  const root = fixture();
  try {
    setVersion(root, '0.2.0', { date: '2026-12-18' });
    const notes = buildNotes(root);
    assert.deepEqual(notes.releases.map((r) => r.version), ['0.2.0', '0.1.0']);
    const r = notes.releases[0];
    assert.equal(r.date, '2026-12-18');
    assert.deepEqual(r.en, [
      { kind: 'added', items: ['New thing with code and bold. Second line of the same bullet.'] },
      { kind: 'fixed', items: ['A bug.'] },
    ]);
    assert.deepEqual(r.fr.map((g) => g.kind), ['added', 'fixed']);
    assert.deepEqual(JSON.parse(get(root, NOTES_FILE)), notes);
    assert.throws(() => parseGroups('### Surprise\n\n- x', 'en'), /unknown changelog heading/);
  } finally {
    cleanup(root);
  }
});

test('promote keeps an existing section, and parse/section helpers agree', () => {
  const again = promoteUnreleased(CHANGELOG_EN.replace('## [0.1.0] - 2026-01-01', '## [0.1.1] - 2026-01-02\n\n- x\n\n## [0.1.0] - 2026-01-01'), '0.1.1', '2026-02-02');
  assert.equal(again.changed, false);
  assert.throws(() => promoteUnreleased('# nothing\n', '1.0.0', '2026-01-01'), /no "## \[Unreleased\]"/);
  const { sections } = parseSections(CHANGELOG_EN);
  assert.deepEqual(sections.map((s) => s.version), ['Unreleased', '0.1.0']);
  assert.equal(sectionText(CHANGELOG_EN, '0.1.0'), '## [0.1.0] - 2026-01-01\n\n### Added\n\n- First release.\n');
  assert.equal(sectionText(CHANGELOG_EN, '9.9.9'), null);
});

test('workspace crates: only those that inherit the workspace version', () => {
  const root = fixture();
  try {
    assert.deepEqual(workspaceCrates(root).sort(), ['od-a', 'opendive']);
  } finally {
    cleanup(root);
  }
});

test('command line: show, bump (minor), invalid input, check exit codes', () => {
  const root = fixture();
  try {
    let c = capture();
    assert.equal(main(['show', '--root', root], c.io), 0);
    assert.deepEqual(c.lines.out, ['0.1.0']);

    c = capture();
    assert.equal(main(['check', '--root', root], c.io), 1, 'the generated release notes do not exist yet');
    c = capture();
    assert.equal(main(['bump', 'minor', '--date', '2026-12-18', '--root', root], c.io), 0, c.lines.err.join('\n'));
    assert.equal(readVersion(root), '0.2.0');
    c = capture();
    assert.equal(main(['check', '--root', root, '--tag', 'v0.2.0'], c.io), 0, c.lines.err.join('\n'));
    c = capture();
    assert.equal(main(['bump', 'patch', '--date', '2026-12-19', '--root', root], c.io), 1, 'an empty [Unreleased] leaves a placeholder: the tool says so');
    assert.equal(readVersion(root), '0.2.1');

    c = capture();
    assert.equal(main(['set', '1.2', '--root', root], c.io), 1);
    assert.match(c.lines.err.join('\n'), /not a valid version/);
    assert.equal(readVersion(root), '0.2.1', 'a rejected version changes nothing');
    c = capture();
    assert.equal(main(['bump', 'enormous', '--root', root], c.io), 1);
    c = capture();
    assert.equal(main(['frobnicate', '--root', root], c.io), 2);
    c = capture();
    assert.equal(main([], c.io), 2);
    c = capture();
    assert.equal(main(['changelog', '0.2.0', '--root', root], c.io), 0);
    assert.match(c.lines.out.join('\n'), /^## \[0\.2\.0\] - 2026-12-18/);
  } finally {
    cleanup(root);
  }
});

test('the real repository is consistent', () => {
  const c = capture();
  const code = main(['check'], c.io);
  assert.equal(code, 0, `${c.lines.err.join('\n')}\n(fix with scripts/version.sh set <version>)`);
});
