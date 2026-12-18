#!/usr/bin/env node
// OpenDive version tool (used through scripts/version.sh).
//
// The version lives in ONE place, the `VERSION` file at the repository root (SemVer, MAJOR.MINOR.PATCH
// with an optional pre-release such as 0.3.0-rc.1). Every manifest that must carry it is a copy that
// this tool keeps in step:
//
//   package.json, apps/desktop/package.json, packages/core/package.json, npm/opendive/package.json,
//   package-lock.json (root + workspaces), apps/desktop/src-tauri/tauri.conf.json, Cargo.toml
//   ([workspace.package]), Cargo.lock (the workspace crates only), packages/core/src/index.ts
//   (CORE_VERSION), and apps/desktop/src/assets/release-notes.json (generated from the changelogs).
//
// Commands:
//   show                     print the version
//   check [--tag vX.Y.Z]     fail (exit 1) when anything disagrees with VERSION, when the changelogs have
//                            no section for it, or when release-notes.json is out of date
//   bump patch|minor|major   compute the next version, then `set` it
//   set X.Y.Z                write the version everywhere, move `[Unreleased]` of CHANGELOG.md and
//                            CHANGELOG.fr.md into a dated `[X.Y.Z]` section, regenerate release-notes.json
//   notes                    regenerate release-notes.json from the changelogs (`notes --check`: only verify)
//   changelog [X.Y.Z]        print the changelog section of a version (default: VERSION), for a release body
//
// Options: --root <dir> (default: the repository), --date YYYY-MM-DD (default: today, UTC).

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export const NOTES_FILE = 'apps/desktop/src/assets/release-notes.json';
export const CHANGELOGS = { en: 'CHANGELOG.md', fr: 'CHANGELOG.fr.md' };

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '..');

export function isSemver(v) {
  return typeof v === 'string' && SEMVER_RE.test(v);
}

export function parseSemver(v) {
  const m = SEMVER_RE.exec(v);
  if (!m) throw new Error(`"${v}" is not a valid version (expected MAJOR.MINOR.PATCH, e.g. 1.4.2 or 1.5.0-rc.1)`);
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? null };
}

/** `patch` of a pre-release releases it (0.3.0-rc.1 -> 0.3.0); otherwise the usual increments. */
export function bumpVersion(current, kind) {
  const v = parseSemver(current);
  switch (kind) {
    case 'major':
      return `${v.major + 1}.0.0`;
    case 'minor':
      return `${v.major}.${v.minor + 1}.0`;
    case 'patch':
      return v.pre ? `${v.major}.${v.minor}.${v.patch}` : `${v.major}.${v.minor}.${v.patch + 1}`;
    default:
      throw new Error(`unknown bump kind "${kind}" (use patch, minor or major)`);
  }
}

// ───────────────────────────── file helpers ─────────────────────────────

const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const exists = (root, rel) => fs.existsSync(path.join(root, rel));
function write(root, rel, text) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ───────────────────────────── manifests ─────────────────────────────

/** A top-level `"version"` of a JSON file, edited in place so the rest of the file is untouched. */
function jsonTarget(rel) {
  const re = /^(  "version": ")([^"]*)(")/m;
  return {
    id: rel,
    entries(root) {
      if (!exists(root, rel)) return [];
      return [{ label: rel, version: JSON.parse(read(root, rel)).version }];
    },
    write(root, version) {
      if (!exists(root, rel)) return false;
      const text = read(root, rel);
      if (!re.test(text)) throw new Error(`${rel}: no top-level "version" field found`);
      const next = text.replace(re, `$1${version}$3`);
      JSON.parse(next);
      if (next === text) return false;
      write(root, rel, next);
      return true;
    },
  };
}

const cargoWorkspaceRe = /(\[workspace\.package\][^[]*?\nversion\s*=\s*")([^"]+)(")/;

const cargoTomlTarget = {
  id: 'Cargo.toml',
  entries(root) {
    const m = cargoWorkspaceRe.exec(read(root, 'Cargo.toml'));
    return [{ label: 'Cargo.toml [workspace.package]', version: m ? m[2] : undefined }];
  },
  write(root, version) {
    const text = read(root, 'Cargo.toml');
    if (!cargoWorkspaceRe.test(text)) throw new Error('Cargo.toml: no [workspace.package] version found');
    const next = text.replace(cargoWorkspaceRe, `$1${version}$3`);
    if (next === text) return false;
    write(root, 'Cargo.toml', next);
    return true;
  },
};

/** Workspace members: `members = ["apps/desktop/src-tauri", "crates/*"]`, one `*` level supported. */
function workspaceMemberDirs(root) {
  const toml = read(root, 'Cargo.toml');
  const m = /members\s*=\s*\[([^\]]*)\]/.exec(toml);
  if (!m) return [];
  const dirs = [];
  for (const raw of m[1].split(',')) {
    const entry = raw.trim().replace(/^["']|["']$/g, '');
    if (!entry) continue;
    if (entry.endsWith('/*')) {
      const base = entry.slice(0, -2);
      const abs = path.join(root, base);
      if (fs.existsSync(abs)) {
        for (const d of fs.readdirSync(abs, { withFileTypes: true })) if (d.isDirectory()) dirs.push(`${base}/${d.name}`);
      }
    } else {
      dirs.push(entry);
    }
  }
  return dirs.sort();
}

/** Names of the workspace crates that take their version from `[workspace.package]`. */
export function workspaceCrates(root) {
  const names = [];
  for (const dir of workspaceMemberDirs(root)) {
    const rel = `${dir}/Cargo.toml`;
    if (!exists(root, rel)) continue;
    const toml = read(root, rel);
    const pkg = /\[package\]([\s\S]*?)(?:\n\[|$)/.exec(toml)?.[1] ?? '';
    const name = /^name\s*=\s*"([^"]+)"/m.exec(pkg)?.[1];
    if (name && /^version\.workspace\s*=\s*true/m.test(pkg)) names.push(name);
  }
  return names;
}

const lockEntryRe = (name) => new RegExp(`(\\[\\[package\\]\\]\\nname = "${escapeRe(name)}"\\nversion = ")([^"]+)("\\n)(?!source = )`);

const cargoLockTarget = {
  id: 'Cargo.lock',
  entries(root) {
    if (!exists(root, 'Cargo.lock')) return [];
    const lock = read(root, 'Cargo.lock');
    const out = [];
    for (const name of workspaceCrates(root)) {
      const m = lockEntryRe(name).exec(lock);
      // A crate cargo has not locked yet is not a mismatch: cargo adds it with the workspace version.
      if (m) out.push({ label: `Cargo.lock ${name}`, version: m[2] });
    }
    return out;
  },
  write(root, version) {
    if (!exists(root, 'Cargo.lock')) return false;
    const lock = read(root, 'Cargo.lock');
    let next = lock;
    for (const name of workspaceCrates(root)) next = next.replace(lockEntryRe(name), `$1${version}$3`);
    if (next === lock) return false;
    write(root, 'Cargo.lock', next);
    return true;
  },
};

/** package-lock.json: the root package and every workspace package that exists in the repository. */
function lockWorkspaceKeys(root, lock) {
  return Object.keys(lock.packages ?? {}).filter((k) => k === '' || (!k.includes('node_modules') && exists(root, `${k}/package.json`)));
}

const packageLockTarget = {
  id: 'package-lock.json',
  entries(root) {
    if (!exists(root, 'package-lock.json')) return [];
    const lock = JSON.parse(read(root, 'package-lock.json'));
    const out = [{ label: 'package-lock.json', version: lock.version }];
    for (const k of lockWorkspaceKeys(root, lock)) out.push({ label: `package-lock.json packages["${k}"]`, version: lock.packages[k].version });
    return out;
  },
  write(root, version) {
    if (!exists(root, 'package-lock.json')) return false;
    const text = read(root, 'package-lock.json');
    const lock = JSON.parse(text);
    lock.version = version;
    for (const k of lockWorkspaceKeys(root, lock)) lock.packages[k].version = version;
    const next = `${JSON.stringify(lock, null, 2)}\n`;
    if (next === text) return false;
    write(root, 'package-lock.json', next);
    return true;
  },
};

const coreVersionRe = /(export const CORE_VERSION = ')([^']*)(')/;

const coreVersionTarget = {
  id: 'packages/core/src/index.ts',
  entries(root) {
    const rel = 'packages/core/src/index.ts';
    if (!exists(root, rel)) return [];
    const m = coreVersionRe.exec(read(root, rel));
    return [{ label: `${rel} CORE_VERSION`, version: m ? m[2] : undefined }];
  },
  write(root, version) {
    const rel = 'packages/core/src/index.ts';
    if (!exists(root, rel)) return false;
    const text = read(root, rel);
    if (!coreVersionRe.test(text)) throw new Error(`${rel}: CORE_VERSION not found`);
    const next = text.replace(coreVersionRe, `$1${version}$3`);
    if (next === text) return false;
    write(root, rel, next);
    return true;
  },
};

const versionFileTarget = {
  id: 'VERSION',
  entries(root) {
    return [{ label: 'VERSION', version: exists(root, 'VERSION') ? read(root, 'VERSION').trim() : undefined }];
  },
  write(root, version) {
    const next = `${version}\n`;
    if (exists(root, 'VERSION') && read(root, 'VERSION') === next) return false;
    write(root, 'VERSION', next);
    return true;
  },
};

export const TARGETS = [
  versionFileTarget,
  jsonTarget('package.json'),
  jsonTarget('apps/desktop/package.json'),
  jsonTarget('packages/core/package.json'),
  jsonTarget('npm/opendive/package.json'),
  jsonTarget('apps/desktop/src-tauri/tauri.conf.json'),
  cargoTomlTarget,
  cargoLockTarget,
  packageLockTarget,
  coreVersionTarget,
];

export function readVersion(root) {
  if (!exists(root, 'VERSION')) throw new Error(`no VERSION file in ${root}`);
  const v = read(root, 'VERSION').trim();
  if (!isSemver(v)) throw new Error(`VERSION contains "${v}", which is not a valid version`);
  return v;
}

// ───────────────────────────── changelog ─────────────────────────────

const HEADING_RE = /^## \[([^\]]+)\](?:\s*-\s*(\S+))?\s*$/;
const LINKREF_RE = /^\[[^\]]+\]:\s+\S+/;

const KINDS = {
  en: { Added: 'added', Changed: 'changed', Deprecated: 'deprecated', Removed: 'removed', Fixed: 'fixed', Security: 'security' },
  fr: { 'Ajouté': 'added', 'Modifié': 'changed', 'Obsolète': 'deprecated', 'Supprimé': 'removed', 'Corrigé': 'fixed', 'Sécurité': 'security' },
};

/** `{ heading, version, date, body }` per `## [..]` section, and the index range of each in `lines`. */
export function parseSections(text) {
  const lines = text.split('\n');
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const m = HEADING_RE.exec(lines[i]);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && !HEADING_RE.test(lines[end]) && !LINKREF_RE.test(lines[end])) end++;
    sections.push({ version: m[1], date: m[2] ?? null, start: i, end, body: lines.slice(i + 1, end).join('\n').trim() });
  }
  return { lines, sections };
}

/** Bullets grouped under their `### Kind` heading. Continuation lines are joined to their bullet. */
export function parseGroups(body, lang) {
  const kinds = KINDS[lang];
  const groups = [];
  let cur = null;
  let item = null;
  const flush = () => {
    if (cur && item !== null) cur.items.push(plain(item));
    item = null;
  };
  for (const raw of body.split('\n')) {
    const h = /^###\s+(.+?)\s*$/.exec(raw);
    if (h) {
      flush();
      const kind = kinds[h[1]];
      if (!kind) throw new Error(`unknown changelog heading "### ${h[1]}" (${lang}); use: ${Object.keys(kinds).join(', ')}`);
      cur = { kind, items: [] };
      groups.push(cur);
    } else if (/^\s*[-*]\s+/.test(raw) && cur) {
      flush();
      item = raw.replace(/^\s*[-*]\s+/, '');
    } else if (raw.trim() && item !== null) {
      item += ` ${raw.trim()}`;
    }
  }
  flush();
  return groups.filter((g) => g.items.length > 0);
}

/** Release notes are shown as plain text: emphasis markers and code ticks are dropped. */
function plain(s) {
  return s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\s+/g, ' ').trim();
}

const PLACEHOLDER = '- TODO: describe this release.';

/**
 * Move the body of `## [Unreleased]` into a new `## [version] - date` section placed under a fresh,
 * empty `[Unreleased]`, and update the compare links at the end. A section that already exists is kept.
 */
export function promoteUnreleased(text, version, date) {
  const { lines, sections } = parseSections(text);
  const unreleased = sections.find((s) => s.version.toLowerCase() === 'unreleased');
  if (!unreleased) throw new Error('the changelog has no "## [Unreleased]" section');
  if (sections.some((s) => s.version === version)) return { text, changed: false, empty: false, note: `section ${version} already exists` };
  const body = unreleased.body;
  const bodyLines = body ? body.split('\n') : ['### Changed', '', PLACEHOLDER];
  const previous = sections.find((s) => s !== unreleased && isSemver(s.version))?.version;
  const out = [
    ...lines.slice(0, unreleased.start + 1),
    '',
    `## [${version}] - ${date}`,
    '',
    ...bodyLines,
    '',
    ...lines.slice(unreleased.end),
  ];
  let next = out.join('\n');
  next = updateLinks(next, version, previous);
  return { text: next, changed: true, empty: !body, note: body ? `moved [Unreleased] into [${version}]` : `[Unreleased] was empty: ${version} has a placeholder` };
}

function updateLinks(text, version, previous) {
  const m = /^\[Unreleased\]:\s+(https?:\/\/\S+?)\/compare\/\S+$/m.exec(text);
  if (!m) return text;
  const base = m[1];
  const added = previous ? `[${version}]: ${base}/compare/v${previous}...v${version}` : `[${version}]: ${base}/releases/tag/v${version}`;
  return text.replace(/^\[Unreleased\]:.*$/m, `[Unreleased]: ${base}/compare/v${version}...HEAD\n${added}`);
}

/** The text of one version's section (heading included), for a release body. */
export function sectionText(text, version) {
  const { lines, sections } = parseSections(text);
  const s = sections.find((x) => x.version === version);
  if (!s) return null;
  return `${lines.slice(s.start, s.end).join('\n').trim()}\n`;
}

// ───────────────────────────── release notes (bundled in the app) ─────────────────────────────

/** `{ releases: [{ version, date, en: [{kind, items}], fr: [...] }] }`, newest first, no Unreleased. */
export function buildNotes(root) {
  const parsed = {};
  for (const [lang, file] of Object.entries(CHANGELOGS)) {
    if (!exists(root, file)) throw new Error(`${file} is missing`);
    parsed[lang] = parseSections(read(root, file)).sections.filter((s) => isSemver(s.version));
  }
  const releases = parsed.en.map((s) => {
    const fr = parsed.fr.find((x) => x.version === s.version);
    return {
      version: s.version,
      date: s.date,
      en: parseGroups(s.body, 'en'),
      fr: fr ? parseGroups(fr.body, 'fr') : [],
    };
  });
  return { generatedBy: 'scripts/version.mjs from CHANGELOG.md and CHANGELOG.fr.md: do not edit', releases };
}

const serializeNotes = (notes) => `${JSON.stringify(notes, null, 2)}\n`;

export function writeNotes(root) {
  const next = serializeNotes(buildNotes(root));
  if (exists(root, NOTES_FILE) && read(root, NOTES_FILE) === next) return false;
  write(root, NOTES_FILE, next);
  return true;
}

// ───────────────────────────── checks ─────────────────────────────

/** Every problem found, as strings (empty = consistent). */
export function problems(root, { tag } = {}) {
  const out = [];
  let version;
  try {
    version = readVersion(root);
  } catch (e) {
    return [e.message];
  }
  if (tag !== undefined && tag.replace(/^v/, '') !== version) out.push(`tag ${tag} does not match VERSION ${version}`);
  for (const t of TARGETS) {
    let entries;
    try {
      entries = t.entries(root);
    } catch (e) {
      out.push(`${t.id}: ${e.message}`);
      continue;
    }
    for (const e of entries) if (e.version !== version) out.push(`${e.label} is ${e.version ?? 'missing'}, VERSION is ${version}`);
  }
  for (const [lang, file] of Object.entries(CHANGELOGS)) {
    if (!exists(root, file)) {
      out.push(`${file} is missing`);
      continue;
    }
    const s = parseSections(read(root, file)).sections.find((x) => x.version === version);
    if (!s) out.push(`${file} has no section for ${version} (run: scripts/version.sh set ${version}, after writing the entries under [Unreleased])`);
    else if (!s.body) out.push(`${file}: the ${version} section is empty`);
    else if (s.body.includes(PLACEHOLDER)) out.push(`${file}: the ${version} section still has the TODO placeholder`);
    else {
      try {
        if (parseGroups(s.body, lang).length === 0) out.push(`${file}: the ${version} section has no bullets under ### headings`);
      } catch (e) {
        out.push(`${file}: ${e.message}`);
      }
    }
  }
  try {
    const want = serializeNotes(buildNotes(root));
    if (!exists(root, NOTES_FILE)) out.push(`${NOTES_FILE} is missing (run: scripts/version.sh notes)`);
    else if (read(root, NOTES_FILE) !== want) out.push(`${NOTES_FILE} is out of date with the changelogs (run: scripts/version.sh notes)`);
  } catch (e) {
    out.push(e.message);
  }
  return out;
}

// ───────────────────────────── commands ─────────────────────────────

export function setVersion(root, version, { date, log = () => {} } = {}) {
  if (!isSemver(version)) throw new Error(`"${version}" is not a valid version (expected MAJOR.MINOR.PATCH)`);
  const day = date ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`"${day}" is not a date (YYYY-MM-DD)`);
  const changed = [];
  for (const t of TARGETS) if (t.write(root, version)) changed.push(t.id);
  for (const [lang, file] of Object.entries(CHANGELOGS)) {
    if (!exists(root, file)) {
      log(`warning: ${file} is missing, not updated`);
      continue;
    }
    const r = promoteUnreleased(read(root, file), version, day);
    if (r.changed) {
      write(root, file, r.text);
      changed.push(file);
    }
    log(`${file} (${lang}): ${r.note}`);
  }
  if (writeNotes(root)) changed.push(NOTES_FILE);
  return changed;
}

function parseArgs(argv) {
  const opts = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root' || a === '--date' || a === '--tag') {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = v;
    } else if (a === '--check') opts.check = true;
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else opts.positional.push(a);
  }
  return opts;
}

const USAGE = `Usage: scripts/version.sh <command> [options]

  show                       print the current version (the VERSION file)
  check [--tag vX.Y.Z]       exit 1 if a manifest, the changelogs or the bundled release notes disagree
  bump patch|minor|major     next version, written everywhere (see "set")
  set X.Y.Z                  write X.Y.Z in every manifest, close [Unreleased] of CHANGELOG.md and
                             CHANGELOG.fr.md as [X.Y.Z], regenerate the bundled release notes
  notes [--check]            regenerate (or only verify) ${NOTES_FILE}
  changelog [X.Y.Z]          print the changelog section of a version (default: the current one)

Options: --root <dir>   repository root (default: this repository)
         --date <day>   release date for set/bump (default: today, UTC)
`;

/** Entry point, usable from tests: returns the exit code. */
export function main(argv, { out = (s) => process.stdout.write(`${s}\n`), err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (e) {
    err(`version: ${e.message}`);
    return 2;
  }
  const [command, arg] = opts.positional;
  if (opts.help || !command) {
    out(USAGE);
    return opts.help ? 0 : 2;
  }
  const root = path.resolve(opts.root ?? REPO_ROOT);
  try {
    switch (command) {
      case 'show':
        out(readVersion(root));
        return 0;
      case 'check': {
        const found = problems(root, { tag: opts.tag });
        if (found.length === 0) {
          out(`version ${readVersion(root)}: all manifests, changelogs and release notes agree`);
          return 0;
        }
        for (const p of found) err(`version: ${p}`);
        err(`version: ${found.length} problem(s). Fix with: scripts/version.sh set ${isSemver(safeVersion(root)) ? safeVersion(root) : 'X.Y.Z'}`);
        return 1;
      }
      case 'bump': {
        if (!arg) throw new Error('bump needs patch, minor or major');
        const next = bumpVersion(readVersion(root), arg);
        const changed = setVersion(root, next, { date: opts.date, log: out });
        out(`version ${readVersion(root)} -> ${next}: updated ${changed.length} file(s)`);
        for (const c of changed) out(`  ${c}`);
        return finish(root, out, err);
      }
      case 'set': {
        if (!arg) throw new Error('set needs a version, e.g. set 1.2.0');
        const changed = setVersion(root, arg, { date: opts.date, log: out });
        out(`version set to ${arg}: updated ${changed.length} file(s)`);
        for (const c of changed) out(`  ${c}`);
        return finish(root, out, err);
      }
      case 'notes': {
        if (opts.check) {
          const want = serializeNotes(buildNotes(root));
          const ok = exists(root, NOTES_FILE) && read(root, NOTES_FILE) === want;
          (ok ? out : err)(ok ? `${NOTES_FILE} is up to date` : `version: ${NOTES_FILE} is out of date (run: scripts/version.sh notes)`);
          return ok ? 0 : 1;
        }
        out(writeNotes(root) ? `${NOTES_FILE} regenerated` : `${NOTES_FILE} already up to date`);
        return 0;
      }
      case 'changelog': {
        const version = arg ?? readVersion(root);
        const t = sectionText(read(root, CHANGELOGS.en), version);
        if (!t) throw new Error(`no section for ${version} in ${CHANGELOGS.en}`);
        out(t.trimEnd());
        return 0;
      }
      default:
        err(`version: unknown command "${command}"`);
        out(USAGE);
        return 2;
    }
  } catch (e) {
    err(`version: ${e.message}`);
    return 1;
  }
}

function safeVersion(root) {
  try {
    return readVersion(root);
  } catch {
    return '';
  }
}

/** After a write, the tree must be consistent; the only thing left to the human is the entries. */
function finish(root, out, err) {
  const found = problems(root);
  if (found.length === 0) return 0;
  for (const p of found) err(`version: ${p}`);
  err('version: written, but the points above need attention');
  return 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
