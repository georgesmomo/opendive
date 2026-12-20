/**
 * Shell command classifier: is a command line the agent is about to run read-only (`ls`, `pwd`,
 * `git status`…) or does it change something, and how badly (delete / overwrite, install, system
 * settings, publish, send)? The whole line is judged once, at the moment it runs (typing it and
 * pressing Enter are one decision, see `session.ts`).
 *
 * Deliberately conservative: anything it does not recognise as read-only is NOT read-only. It is a
 * heuristic over the text, not a shell parser: quoting is followed well enough to split commands and
 * find redirections; aliases, functions and scripts are unknown (unknown = not read-only).
 */
import type { SensitiveKind } from '../contracts/settings';

export interface ShellVerdict {
  /** True only when every command of the line is known to only read. */
  readOnly: boolean;
  /** The most serious kind found (absent when read-only). */
  kind?: SensitiveKind;
  /** Plain English, for the audit log and as the card's fallback text. */
  reason: string;
  /** Stable id of the rule that decided (tests, translated card text). */
  rule: string;
}

/** Commands that only read (with the exceptions handled in `judgeSimple`). */
const READ_ONLY = new Set([
  'ls', 'll', 'la', 'l', 'dir', 'vdir', 'pwd', 'cd', 'pushd', 'popd', 'echo', 'printf', 'cat', 'tac', 'less', 'more', 'most', 'bat', 'batcat',
  'head', 'tail', 'wc', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'find', 'fd', 'fdfind', 'locate', 'which', 'whereis', 'type', 'whoami',
  'id', 'groups', 'date', 'cal', 'ncal', 'uptime', 'uname', 'hostname', 'df', 'du', 'free', 'ps', 'pgrep', 'top', 'htop', 'btop', 'env',
  'printenv', 'history', 'file', 'stat', 'tree', 'man', 'info', 'help', 'clear', 'reset', 'true', 'false', 'test', '[', 'sort', 'uniq',
  'cut', 'tr', 'column', 'nl', 'fold', 'fmt', 'diff', 'cmp', 'comm', 'md5sum', 'sha1sum', 'sha256sum', 'sha512sum', 'b2sum', 'cksum',
  'basename', 'dirname', 'realpath', 'readlink', 'lsblk', 'lscpu', 'lsusb', 'lspci', 'lsmod', 'lsof', 'nproc', 'ping', 'traceroute',
  'tracepath', 'dig', 'nslookup', 'host', 'whois', 'w', 'who', 'last', 'jq', 'yq', 'xxd', 'hexdump', 'od', 'strings', 'sleep', 'seq',
  'expr', 'bc', 'neofetch', 'fastfetch', 'screenfetch', 'ss', 'netstat', 'dmesg', 'journalctl', 'sed', 'awk', 'gawk', 'mawk', 'zcat',
  'zless', 'zgrep', 'xzcat', 'bzcat', 'column', 'getent', 'locale', 'tty', 'arch', 'lsb_release', 'sensors', 'vmstat', 'iostat', 'exit',
  'logout', 'alias', 'export', 'unset', 'set', 'shopt', 'source-highlight', 'wl-paste', 'xclip', 'xsel', 'fc-list', 'xdpyinfo', 'xrandr',
  // PowerShell / cmd
  'get-childitem', 'gci', 'get-content', 'gc', 'get-process', 'gps', 'get-location', 'gl', 'get-item', 'gi', 'select-string', 'sls',
  'get-command', 'gcm', 'get-help', 'get-date', 'get-service', 'gsv', 'get-computerinfo', 'get-volume', 'write-output', 'write-host',
  'set-location', 'sl', 'chdir', 'ver', 'systeminfo', 'tasklist', 'ipconfig', 'where', 'cls', 'findstr',
]);

/** Package managers: read-only sub-commands, and those that install or remove software. */
const PACKAGE_MANAGERS = new Set([
  'apt', 'apt-get', 'aptitude', 'dnf', 'yum', 'zypper', 'pacman', 'yay', 'paru', 'apk', 'snap', 'flatpak', 'brew', 'port', 'pkg',
  'winget', 'choco', 'scoop', 'pip', 'pip3', 'pipx', 'npm', 'pnpm', 'yarn', 'bun', 'gem', 'cargo', 'conda', 'mamba', 'nix-env', 'dpkg', 'rpm',
]);
const PKG_READ = new Set(['list', 'search', 'show', 'info', 'policy', 'ls', 'view', 'outdated', 'freeze', 'query', 'madison', 'depends', 'rdepends', 'why', 'audit', 'help', 'version', '--version', 'check']);
const PKG_INSTALL = new Set([
  'install', 'add', 'i', 'in', 'remove', 'rm', 'uninstall', 'un', 'purge', 'erase', 'autoremove', 'upgrade', 'update', 'up', 'dist-upgrade',
  'full-upgrade', 'reinstall', 'refresh', 'link', 'global', 'clean', 'autoclean',
]);
/** Option-style package managers (case matters: pacman -S installs, -Ss searches). */
const PKG_FLAGS: Record<string, { install: RegExp; read: RegExp }> = {
  pacman: { install: /^-(S|U|R)[a-zA-Z]*$/, read: /^-(Q[a-zA-Z]*|Ss|Si|Sl|Sg|F[a-zA-Z]*)$/ },
  yay: { install: /^-(S|U|R)[a-zA-Z]*$/, read: /^-(Q[a-zA-Z]*|Ss|Si|Ps|G)$/ },
  paru: { install: /^-(S|U|R)[a-zA-Z]*$/, read: /^-(Q[a-zA-Z]*|Ss|Si)$/ },
  dpkg: { install: /^(-i|--install|-r|--remove|-P|--purge|--configure|--unpack)$/, read: /^(-l|--list|-L|--listfiles|-s|--status|-S|--search|-p|--print-avail|--get-selections)$/ },
  rpm: { install: /^-(i|U|F|e)[a-z]*$|^--(install|upgrade|erase)$/, read: /^-q[a-z]*$|^--query$|^-V$/ },
};

/** Delete / overwrite / format. */
const DESTRUCTIVE = new Set(['rm', 'rmdir', 'shred', 'unlink', 'wipe', 'srm', 'trash', 'trash-put', 'trash-empty', 'truncate', 'dd', 'mkfs',
  'mke2fs', 'mkswap', 'fdisk', 'sfdisk', 'cfdisk', 'gdisk', 'parted', 'wipefs', 'blkdiscard', 'format', 'del', 'erase', 'rd',
  'remove-item', 'ri', 'clear-content', 'format-volume', 'clear-disk', 'clear-recyclebin']);

/** System and security settings, services, users, power. */
const SYSTEM = new Set(['shutdown', 'reboot', 'poweroff', 'halt', 'init', 'telinit', 'service', 'ufw', 'iptables', 'ip6tables', 'nft',
  'firewall-cmd', 'setenforce', 'passwd', 'chpasswd', 'useradd', 'userdel', 'usermod', 'adduser', 'deluser', 'groupadd', 'groupdel',
  'visudo', 'mount', 'umount', 'sysctl', 'modprobe', 'rmmod', 'insmod', 'update-grub', 'grub-install', 'efibootmgr', 'chattr',
  'set-executionpolicy', 'bcdedit', 'netsh', 'reg', 'regedit', 'sc', 'stop-computer', 'restart-computer', 'set-itemproperty',
  'loginctl', 'update-alternatives', 'locale-gen', 'swapon', 'swapoff', 'cryptsetup', 'chmod', 'chown', 'chgrp', 'setfacl']);

/** Outward-facing: mail. */
const MAIL = new Set(['mail', 'mailx', 'sendmail', 'mutt', 'neomutt', 'msmtp', 'send-mailmessage']);

/** Wrappers that run the rest of the line (the real command follows). */
const WRAPPERS = new Set(['env', 'time', 'nohup', 'nice', 'ionice', 'command', 'builtin', 'exec', 'stdbuf', 'timeout', 'watch', 'unbuffer', 'caffeinate']);
const ADMIN = new Set(['sudo', 'doas', 'pkexec', 'su', 'run0', 'gsudo']);

/** Interpreters and evaluators: what they run cannot be judged from the line. */
const INTERPRETERS = new Set(['sh', 'bash', 'zsh', 'fish', 'dash', 'ksh', 'csh', 'tcsh', 'python', 'python2', 'python3', 'node', 'nodejs', 'deno',
  'perl', 'ruby', 'php', 'lua', 'pwsh', 'powershell', 'cmd', 'osascript', 'eval', 'source', '.', 'xargs', 'invoke-expression', 'iex',
  'start-process', 'parallel']);

const SEVERITY: SensitiveKind[] = ['delete', 'install', 'system-settings', 'publish', 'send-message', 'credentials', 'payment', 'shell'];

/** Every known command (read-only or not): a line starting with one of these looks like a shell command. */
const KNOWN = new Set<string>([...READ_ONLY, ...PACKAGE_MANAGERS, ...DESTRUCTIVE, ...SYSTEM, ...MAIL, ...WRAPPERS, ...ADMIN, ...INTERPRETERS,
  'git', 'systemctl', 'crontab', 'gsettings', 'dconf', 'nmcli', 'hostnamectl', 'timedatectl', 'docker', 'podman', 'kubectl', 'curl', 'wget',
  'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'telnet', 'ftp', 'kill', 'killall', 'pkill', 'xkill', 'mv', 'cp', 'ln', 'mkdir', 'touch', 'tee',
  'install', 'make', 'cmake', 'tar', 'zip', 'unzip', 'gzip', 'gunzip', 'xz', '7z', 'code', 'vim', 'vi', 'nano', 'emacs', 'gedit', 'xdg-open',
  'open', 'start', 'sync', 'npx', 'go', 'java', 'javac', 'gcc', 'g++', 'clang', 'rustc', 'move-item', 'copy-item', 'new-item', 'set-content',
  'out-file', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'copy', 'move', 'ren', 'rename', 'md', 'mkdir']);

const reason = (kind: SensitiveKind | undefined, text: string, rule: string, readOnly = false): ShellVerdict =>
  ({ readOnly, ...(kind ? { kind } : {}), reason: text, rule });

/**
 * Split a line into simple commands (by `;`, `&&`, `||`, `|`, `&`, new lines) outside quotes, and
 * collect the shell features that matter: redirections, command substitution, pipes into a shell.
 */
interface Parsed {
  /** Each simple command as words (quotes removed), with the separator that FOLLOWS it. */
  commands: Array<{ words: string[]; next: string }>;
  /** Redirection targets written with `>` (overwrite) and `>>` (append). */
  overwrite: string[];
  append: string[];
  substitution: boolean;
  unbalanced: boolean;
}

function parse(line: string): Parsed {
  const out: Parsed = { commands: [], overwrite: [], append: [], substitution: false, unbalanced: false };
  let words: string[] = [];
  let word = '';
  let has = false;
  let quote: '"' | "'" | null = null;
  let redirect: 'overwrite' | 'append' | null = null;
  const endWord = () => {
    if (!has) return;
    if (redirect) {
      (redirect === 'overwrite' ? out.overwrite : out.append).push(word);
      redirect = null;
    } else words.push(word);
    word = '';
    has = false;
  };
  const endCommand = (sep: string) => {
    endWord();
    if (words.length) out.commands.push({ words, next: sep });
    words = [];
  };
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    const n = line[i + 1];
    if (quote) {
      if (c === quote) quote = null;
      else {
        if (quote === '"' && (c === '`' || (c === '$' && n === '('))) out.substitution = true;
        word += c;
      }
      continue;
    }
    if (c === '\\' && n !== undefined) { word += n; has = true; i++; continue; }
    if (c === '"' || c === "'") { quote = c; has = true; continue; }
    if (c === '`' || (c === '$' && n === '(') || ((c === '<' || c === '>') && n === '(')) { out.substitution = true; word += c; has = true; continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === '\n' || c === '\r' || c === ';') { endCommand(';'); continue; }
    if (c === '&' && n === '&') { endCommand('&&'); i++; continue; }
    if (c === '|' && n === '|') { endCommand('||'); i++; continue; }
    if (c === '|') { endCommand('|'); continue; }
    if (c === '>') {
      // `2>&1`, `>&2`: duplicating a descriptor writes no file
      endWordUnlessDescriptor();
      const append = n === '>';
      if (append) i++;
      if (line[i + 1] === '|') i++;
      if (line[i + 1] === '&') { i++; while (/[0-9-]/.test(line[i + 1] ?? '')) i++; continue; }
      redirect = append ? 'append' : 'overwrite';
      continue;
    }
    if (c === '&' && n === '>') { endWord(); redirect = 'overwrite'; i++; if (line[i + 1] === '>') { redirect = 'append'; i++; } continue; }
    if (c === '&') { endCommand('&'); continue; }
    if (c === '<') { endWord(); continue; }
    word += c;
    has = true;
  }
  if (quote) out.unbalanced = true;
  endCommand('');
  return out;

  function endWordUnlessDescriptor() {
    // "2>" / "1>": the digits are the descriptor, not a word of the command
    if (has && /^[0-9]$/.test(word)) { word = ''; has = false; return; }
    endWord();
  }
}

const baseName = (w: string) => {
  const s = w.toLowerCase();
  const slash = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  // `mkfs.ext4` is mkfs; `python3.12` is python3
  return (slash >= 0 ? s.slice(slash + 1) : s).replace(/\.exe$/, '').replace(/^(mkfs|mkfs\.[a-z0-9]+)$/, 'mkfs').replace(/^(python3|python2)\.\d+$/, '$1');
};

const isDevNull = (t: string) => /^\/dev\/(null|stdout|stderr|tty)$/i.test(t) || /^nul$/i.test(t) || t === '$null';

/** The words of a simple command once wrappers and `VAR=value` assignments are skipped. */
function unwrap(words: string[]): { words: string[]; admin: boolean } {
  let i = 0;
  let admin = false;
  while (i < words.length) {
    const w = words[i]!;
    const b = baseName(w);
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) { i++; continue; }
    if (ADMIN.has(b)) {
      admin = true;
      i++;
      // options of sudo / su (`-u user`, `-c "cmd"` is a nested line: treated as an interpreter)
      while (i < words.length && words[i]!.startsWith('-')) {
        const opt = words[i]!;
        i++;
        if (/^-(u|g|p|h|C|D|r|t|U)$/.test(opt)) i++;
        if (b === 'su' && opt === '-c') return { words: ['sh', '-c', ...words.slice(i)], admin };
      }
      continue;
    }
    if (WRAPPERS.has(b)) {
      i++;
      while (i < words.length && words[i]!.startsWith('-')) i++;
      // `timeout 5 cmd`, `nice -n 10 cmd`
      if ((b === 'timeout' || b === 'nice') && i < words.length && /^[0-9.]+[smhd]?$/.test(words[i]!)) i++;
      continue;
    }
    break;
  }
  return { words: words.slice(i), admin };
}

const VERSION_OR_HELP = /^(--version|-v|-V|--help|-h|-\?|\/\?|version|help)$/;

/** One simple command (already unwrapped). */
function judgeSimple(words: string[]): ShellVerdict {
  const cmd = baseName(words[0] ?? '');
  const args = words.slice(1);
  const lower = args.map((a) => a.toLowerCase());
  const has = (re: RegExp) => lower.some((a) => re.test(a));
  if (!cmd) return reason(undefined, 'empty command', 'empty', true);
  if (args.length === 1 && VERSION_OR_HELP.test(args[0]!) && !DESTRUCTIVE.has(cmd)) return reason(undefined, `${cmd} ${args[0]} only prints information`, 'version', true);

  if (cmd === 'git') return judgeGit(lower);
  if (DESTRUCTIVE.has(cmd)) {
    if (cmd === 'dd') return reason('delete', 'dd writes raw data over a file or a disk', 'dd');
    if (/^(mkfs|mke2fs|mkswap|fdisk|sfdisk|cfdisk|gdisk|parted|wipefs|blkdiscard|format|format-volume|clear-disk)/.test(cmd)) return reason('delete', `${cmd} formats or repartitions a disk`, 'format');
    return reason('delete', `${cmd} deletes or empties files`, 'delete');
  }
  if (PACKAGE_MANAGERS.has(cmd)) {
    const flags = PKG_FLAGS[cmd];
    if (flags) {
      // read first: pacman -Ss (search) also starts like -S (install)
      if (args.some((a) => flags.read.test(a)) || args.length === 0) return reason(undefined, `${cmd} only lists or shows packages`, 'package-read', true);
      if (args.some((a) => flags.install.test(a))) return reason('install', `${cmd} ${args.find((a) => flags.install.test(a))} installs or removes software`, 'package-install');
      return reason('shell', `${cmd} changes the system`, 'package-other');
    }
    const sub = lower.find((a) => !a.startsWith('-')) ?? '';
    if (PKG_INSTALL.has(sub) || (cmd === 'cargo' && sub === 'install') || has(/^(install|uninstall|remove|purge)$/)) return reason('install', `${cmd} ${sub} installs, updates or removes software`, 'package-install');
    if (PKG_READ.has(sub) || !sub) return reason(undefined, `${cmd} ${sub} only lists or shows packages`, 'package-read', true);
    return reason('shell', `${cmd} ${sub} changes the project or the system`, 'package-other');
  }
  if (cmd === 'systemctl' || cmd === 'service') {
    const sub = lower.find((a) => !a.startsWith('-')) ?? '';
    if (/^(status|list-units|list-unit-files|is-active|is-enabled|is-failed|show|cat|list-timers|--version)$/.test(sub) || (!sub && cmd === 'systemctl')) return reason(undefined, `${cmd} ${sub} only shows services`, 'systemctl-read', true);
    return reason('system-settings', `${cmd} ${sub} starts, stops or changes system services`, 'systemctl');
  }
  if (cmd === 'crontab') return has(/^-l$/) ? reason(undefined, 'crontab -l only lists', 'crontab-read', true) : reason(has(/^-r$/) ? 'delete' : 'system-settings', 'crontab changes scheduled tasks', 'crontab');
  if (cmd === 'gsettings' || cmd === 'dconf') return has(/^(get|list-keys|list-schemas|list-recursively|read|list|dump|range|describe)$/) ? reason(undefined, `${cmd} only reads settings`, 'gsettings-read', true) : reason('system-settings', `${cmd} changes desktop settings`, 'gsettings');
  if (cmd === 'nmcli') return has(/^(delete|down|up|modify|add|connect|disconnect|on|off|radio)$/) ? reason('system-settings', 'nmcli changes network settings', 'nmcli') : reason(undefined, 'nmcli only shows the network', 'nmcli-read', true);
  if (cmd === 'hostnamectl' || cmd === 'timedatectl') return has(/^set-/) ? reason('system-settings', `${cmd} changes system settings`, 'set-system') : reason(undefined, `${cmd} only shows`, 'show-system', true);
  if (cmd === 'ip') return has(/^(add|del|delete|set|flush|change|replace)$/) ? reason('system-settings', 'ip changes the network configuration', 'ip-set') : reason(undefined, 'ip only shows the network', 'ip-read', true);
  if (cmd === 'docker' || cmd === 'podman' || cmd === 'kubectl') {
    const sub = lower.find((a) => !a.startsWith('-')) ?? '';
    if (/^(ps|images|logs|inspect|version|info|top|stats|get|describe|events|history|port|diff)$/.test(sub)) return reason(undefined, `${cmd} ${sub} only shows`, 'container-read', true);
    if (/^(rm|rmi|prune|delete|kill|down)$/.test(sub) || has(/^prune$/)) return reason('delete', `${cmd} ${sub} deletes containers or data`, 'container-delete');
    return reason('shell', `${cmd} ${sub} runs or changes containers`, 'container');
  }
  if (SYSTEM.has(cmd)) {
    if (cmd === 'mount' && args.length === 0) return reason(undefined, 'mount without arguments only lists', 'mount-read', true);
    if (cmd === 'reg' && has(/^query$/)) return reason(undefined, 'reg query only reads', 'reg-read', true);
    if (cmd === 'sc' && has(/^(query|qc)$/)) return reason(undefined, 'sc query only reads', 'sc-read', true);
    if (cmd === 'sysctl' && !has(/^-w$|=/)) return reason(undefined, 'sysctl only reads', 'sysctl-read', true);
    if (cmd === 'chmod' || cmd === 'chown' || cmd === 'chgrp' || cmd === 'setfacl') return reason('system-settings', `${cmd} changes file permissions or owners`, 'permissions');
    return reason('system-settings', `${cmd} changes system or security settings`, 'system');
  }
  if (MAIL.has(cmd)) return reason('send-message', `${cmd} sends e-mail`, 'mail');
  if (INTERPRETERS.has(cmd)) {
    if (args.length === 0 && !/^(eval|source|\.|xargs|iex|invoke-expression)$/.test(cmd)) return reason('shell', `${cmd} opens an interactive shell or interpreter`, 'interpreter');
    return reason('shell', `${cmd} runs code that cannot be judged from the line`, 'interpreter');
  }
  if (cmd === 'curl') {
    if (has(/^(-o|-O|--output|--remote-name|-d|--data|--data-.*|-F|--form|-T|--upload-file|-X|--request|--json)$/) || has(/^-[a-z]*[oOdFT]$/)) return reason('shell', 'curl sends data or writes a file', 'curl-write');
    return reason(undefined, 'curl only downloads to the screen', 'curl-read', true);
  }
  if (cmd === 'wget') return reason('shell', 'wget downloads files to disk', 'wget');
  if (/^(ssh|scp|sftp|rsync|nc|ncat|telnet|ftp)$/.test(cmd)) return reason('shell', `${cmd} connects to another machine`, 'remote');
  if (/^(kill|killall|pkill|xkill|stop-process|taskkill)$/.test(cmd)) return reason('shell', `${cmd} stops running programs`, 'kill');
  if (/^(mv|move|move-item|ren|rename|cp|copy|copy-item|ln|install|rsync|tee|set-content|out-file)$/.test(cmd)) {
    if (cmd === 'tee' && args.every((a) => a.startsWith('-') || isDevNull(a))) return reason(undefined, 'tee only prints', 'tee-null', true);
    return reason('shell', `${cmd} writes, moves or may overwrite files`, 'write-files');
  }
  if (READ_ONLY.has(cmd)) {
    if ((cmd === 'find' || cmd === 'fd' || cmd === 'fdfind') && has(/^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls|x|-exec|-exec-batch|x|X)$/)) return reason('delete', `${cmd} with ${args.find((a) => /^-/.test(a) && /delete|exec|ok|fprint|fls|^-x$|^-X$/i.test(a))} changes or deletes files`, 'find-action');
    if ((cmd === 'sed' || cmd === 'awk' || cmd === 'gawk') && has(/^(-i.*|--in-place.*|inplace)$/)) return reason('delete', `${cmd} -i rewrites files in place`, 'in-place');
    if ((cmd === 'awk' || cmd === 'gawk' || cmd === 'mawk') && args.some((a) => /system\s*\(|\|\s*"|>\s*"/.test(a))) return reason('shell', `${cmd} program runs commands or writes files`, 'awk-system');
    if (cmd === 'sort' && has(/^(-o|--output.*)$/)) return reason('shell', 'sort -o writes a file', 'sort-output');
    if ((cmd === 'journalctl') && has(/^--(vacuum|rotate|flush)/)) return reason('delete', 'journalctl deletes logs', 'journal-vacuum');
    if (cmd === 'dmesg' && has(/^(-c|-C|--clear|--read-clear)$/)) return reason('delete', 'dmesg -c clears the kernel log', 'dmesg-clear');
    if (cmd === 'hostname' && args.some((a) => !a.startsWith('-'))) return reason('system-settings', 'hostname changes the machine name', 'set-system');
    if (cmd === 'date' && has(/^(-s|--set.*)$/)) return reason('system-settings', 'date -s changes the clock', 'set-system');
    if (cmd === 'xclip' || cmd === 'xsel') return has(/^-o$|^--output$|^-out$/) ? reason(undefined, `${cmd} only reads the clipboard`, 'clipboard-read', true) : reason('shell', `${cmd} replaces the clipboard`, 'clipboard-write');
    return reason(undefined, `${cmd} only reads or prints`, 'read-only', true);
  }
  return reason('shell', `"${cmd}" is not a command OpenDive knows to be read-only`, 'unknown');
}

function judgeGit(args: string[]): ShellVerdict {
  // skip global options (`git -C dir status`, `git --no-pager log`)
  let i = 0;
  while (i < args.length && args[i]!.startsWith('-')) i += /^(-c|-C|--git-dir|--work-tree)$/.test(args[i]!) ? 2 : 1;
  const sub = args[i] ?? '';
  const rest = args.slice(i + 1);
  const has = (re: RegExp) => rest.some((a) => re.test(a));
  if (sub === 'push') {
    if (has(/^(-f|--force|--force-with-lease.*|--mirror|--delete|-d|--prune)$/) || rest.some((a) => a.startsWith('+') || a.startsWith(':'))) return reason('publish', 'git push --force rewrites or deletes history on the remote', 'git-force-push');
    return reason('publish', 'git push publishes commits to a remote', 'git-push');
  }
  if (sub === 'reset' && has(/^--(hard|merge|keep)$/)) return reason('delete', 'git reset --hard discards local changes', 'git-discard');
  if (sub === 'clean' && has(/^-[a-z]*f|^--force$/)) return reason('delete', 'git clean -f deletes untracked files', 'git-discard');
  if ((sub === 'checkout' && (has(/^(--|\.|-f|--force)$/))) || sub === 'restore') return reason('delete', `git ${sub} discards local changes`, 'git-discard');
  if (sub === 'branch' && has(/^(-d|-D|--delete|-m|-M|--move|-c|-C|-f|--force)$/)) return reason('delete', 'git branch -D deletes a branch', 'git-branch-delete');
  if (sub === 'stash' && /^(drop|clear)$/.test(rest[0] ?? '')) return reason('delete', `git stash ${rest[0]} deletes stashed changes`, 'git-stash-drop');
  if (sub === 'tag' && has(/^(-d|--delete|-f|--force)$/)) return reason('delete', 'git tag -d deletes a tag', 'git-tag-delete');
  const READ = /^(status|log|diff|show|blame|shortlog|ls-files|ls-tree|ls-remote|rev-parse|rev-list|describe|grep|reflog|whatchanged|cat-file|count-objects|help|version|--version|cherry|range-diff|annotate|name-rev|for-each-ref|show-ref|show-branch|check-ignore|var)$/;
  if (READ.test(sub)) return reason(undefined, `git ${sub} only reads the repository`, 'git-read', true);
  if (sub === 'branch' && rest.every((a) => /^(-a|-r|-v|-vv|--list|-l|--all|--remotes|--show-current|--contains|--merged|--no-merged|--sort=.*)$/.test(a) || !a.startsWith('-') && rest.includes('--list'))) return reason(undefined, 'git branch only lists branches', 'git-read', true);
  if (sub === 'remote' && (rest.length === 0 || /^(-v|--verbose|show|get-url)$/.test(rest[0] ?? ''))) return reason(undefined, 'git remote only lists remotes', 'git-read', true);
  if (sub === 'tag' && (rest.length === 0 || has(/^(-l|--list|-n.*)$/))) return reason(undefined, 'git tag only lists tags', 'git-read', true);
  if (sub === 'stash' && /^(list|show)$/.test(rest[0] ?? '')) return reason(undefined, `git stash ${rest[0]} only reads`, 'git-read', true);
  if (sub === 'config' && has(/^(--get.*|--list|-l)$/)) return reason(undefined, 'git config --get only reads', 'git-read', true);
  if (!sub) return reason(undefined, 'git without a command prints help', 'git-read', true);
  return reason('shell', `git ${sub} changes the repository`, 'git-change');
}

function worst(a: ShellVerdict, b: ShellVerdict): ShellVerdict {
  if (a.readOnly) return b;
  if (b.readOnly) return a;
  return SEVERITY.indexOf(b.kind!) < SEVERITY.indexOf(a.kind!) ? b : a;
}

/** Judge a whole command line (one or several commands). */
export function classifyShellCommand(line: string): ShellVerdict {
  const text = line.trim();
  if (!text) return reason(undefined, 'empty command line', 'empty', true);
  const p = parse(text);
  let verdict = reason(undefined, 'every command only reads', 'read-only', true);
  if (p.unbalanced) verdict = worst(verdict, reason('shell', 'the command line has an unclosed quote', 'unbalanced'));
  if (p.substitution) verdict = worst(verdict, reason('shell', 'the line runs a command inside another one ($(…), backticks)', 'substitution'));
  const over = p.overwrite.filter((t) => !isDevNull(t));
  if (over.length) verdict = worst(verdict, reason('delete', `> overwrites ${over[0]}`, 'redirect-overwrite'));
  const app = p.append.filter((t) => !isDevNull(t));
  if (app.length) verdict = worst(verdict, reason('shell', `>> writes to ${app[0]}`, 'redirect-append'));
  p.commands.forEach((c, idx) => {
    const { words, admin } = unwrap(c.words);
    let v = judgeSimple(words);
    // `curl … | sh`, `iwr … | iex`: download and run
    const prev = p.commands[idx - 1];
    if (prev && prev.next === '|') {
      const cmd = baseName(words[0] ?? '');
      const prevCmd = baseName(unwrap(prev.words).words[0] ?? '');
      if (INTERPRETERS.has(cmd) && /^(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod|fetch)$/.test(prevCmd)) v = reason('install', `${prevCmd} … | ${cmd} downloads a script and runs it`, 'download-run');
      else if (INTERPRETERS.has(cmd)) v = reason('shell', `the output is run by ${cmd}`, 'pipe-interpreter');
    }
    if (admin) v = worst(v.readOnly ? reason('system-settings', 'runs with administrator rights (sudo)', 'admin') : v, reason('system-settings', 'runs with administrator rights (sudo)', 'admin'));
    verdict = worst(verdict, v);
  });
  return verdict;
}

/**
 * True when the text reads like a command line (first word a known command, a path to a program, or
 * shell syntax around a known command) rather than prose or a search query: "ls ~", "./build.sh",
 * "sudo apt install x" yes; "AdaLovelace", "Ada Lovelace", "https://example.org" no.
 */
export function looksLikeShellCommand(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 2000) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return false;
  const p = parse(t);
  const first = p.commands[0];
  if (!first) return false;
  const { words } = unwrap(first.words);
  const w = words[0] ?? first.words[0] ?? '';
  if (/^(\.{0,2}\/|~\/)[^\s]*$/.test(w) && w.length > 1) return true; // ./script.sh, /usr/bin/x, ~/bin/x
  const b = baseName(w);
  if (!KNOWN.has(b) && !KNOWN.has(baseName(first.words[0] ?? ''))) return false;
  // a known word followed by plain prose is still ambiguous ("find my keys"); short lines and lines
  // with shell syntax or options are commands
  const rest = words.slice(1);
  if (rest.length === 0) return true;
  if (rest.some((a) => /^-|[~/.*$|><&;=]/.test(a))) return true;
  return rest.length <= 3 && rest.every((a) => !/^[A-Z][a-z]+$/.test(a));
}
