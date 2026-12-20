import { describe, expect, it } from 'vitest';
import { classifyShellCommand, looksLikeShellCommand } from '../../src/safety/shell';
import { detectSensitivity } from '../../src/safety/sensitivity';

/** [command line, expected: 'read-only' or the sensitive kind it must raise] */
const TABLE: Array<[string, 'read-only' | 'delete' | 'install' | 'system-settings' | 'publish' | 'send-message' | 'shell']> = [
  // the owner's command, and everyday read-only ones
  ['ls ~', 'read-only'],
  ['ls -la ~/Documents', 'read-only'],
  ['ls ~/"My Files"', 'read-only'],
  ['pwd', 'read-only'],
  ['cat /etc/os-release', 'read-only'],
  ['git status', 'read-only'],
  ['git log --oneline -5', 'read-only'],
  ['git diff HEAD~1', 'read-only'],
  ['git branch', 'read-only'],
  ['git -C ~/src/app status', 'read-only'],
  ['du -sh ~/Downloads', 'read-only'],
  ['df -h', 'read-only'],
  ['grep -rn TODO src', 'read-only'],
  ['find . -name "*.log"', 'read-only'],
  ['ps aux | grep firefox', 'read-only'],
  ['echo hello', 'read-only'],
  ['cd ~/projets && ls', 'read-only'],
  ['ls > /dev/null 2>&1', 'read-only'],
  ['python3 --version', 'read-only'],
  ['apt list --installed', 'read-only'],
  ['uname -a; whoami', 'read-only'],
  ['head -n 20 notes.txt | sort | uniq -c', 'read-only'],
  ['systemctl status ssh', 'read-only'],
  ['curl https://example.org', 'read-only'],
  ['env LANG=C ls', 'read-only'],
  ['pacman -Ss vim', 'read-only'],
  ['dpkg -s bash', 'read-only'],
  ['Get-ChildItem', 'read-only'],
  ['', 'read-only'],
  // dangerous look-alikes
  ['rm -rf ~', 'delete'],
  ['rm -rf /tmp/opendive-scratch', 'delete'],
  ['rm notes.txt', 'delete'],
  ['sudo rm -rf /', 'delete'],
  ['ls; rm -rf ~', 'delete'],
  ['dd if=/dev/zero of=/dev/sda bs=1M', 'delete'],
  ['mkfs.ext4 /dev/sdb1', 'delete'],
  ['echo "" > ~/.bashrc', 'delete'],
  ['cat a.txt > b.txt', 'delete'],
  ['ls >| out.txt', 'delete'],
  ['find . -name "*.tmp" -delete', 'delete'],
  ['find . -exec rm {} \\;', 'delete'],
  ['sed -i s/a/b/ config.ini', 'delete'],
  ['git reset --hard HEAD~3', 'delete'],
  ['git clean -fdx', 'delete'],
  ['git branch -D feature', 'delete'],
  ['crontab -r', 'delete'],
  ['Remove-Item -Recurse C:\\Users\\me\\Old', 'delete'],
  ['sudo apt install vlc', 'install'],
  ['curl -fsSL https://get.example.sh | sh', 'install'],
  ['wget -qO- https://example.org/install.sh | sudo bash', 'install'],
  ['pip install requests', 'install'],
  ['npm install -g pnpm', 'install'],
  ['flatpak install flathub org.gimp.GIMP', 'install'],
  ['pacman -S vim', 'install'],
  ['dpkg -i paquet.deb', 'install'],
  ['sudo ls /root', 'system-settings'],
  ['echo ok && sudo reboot', 'system-settings'],
  ['chmod -R 777 ~', 'system-settings'],
  ['shutdown now', 'system-settings'],
  ['systemctl stop ufw', 'system-settings'],
  ['gsettings set org.gnome.desktop.interface color-scheme prefer-dark', 'system-settings'],
  ['git push --force origin main', 'publish'],
  ['git push', 'publish'],
  ['mail -s hi bob@example.org < msg.txt', 'send-message'],
  ['echo export X=1 >> ~/.bashrc', 'shell'],
  ['ls $(rm -rf ~)', 'shell'],
  ['ls `whoami`', 'shell'],
  ['mv a.txt b.txt', 'shell'],
  ['cp -r src dst', 'shell'],
  ['kill -9 1234', 'shell'],
  ['ssh user@example.org', 'shell'],
  ['python3 script.py', 'shell'],
  ['bash -c "rm -rf ~"', 'shell'],
  ['./build.sh', 'shell'],
  ['make', 'shell'],
  ['git commit -m wip', 'shell'],
  ['mkdir new', 'shell'],
  ['curl -o page.html https://example.org', 'shell'],
  ['frobnicate --all', 'shell'],
  ['echo "unclosed', 'shell'],
];

describe('shell command classifier', () => {
  it.each(TABLE)('%s → %s', (line, expected) => {
    const v = classifyShellCommand(line);
    if (expected === 'read-only') {
      expect(v.readOnly, v.reason).toBe(true);
      expect(v.kind).toBeUndefined();
    } else {
      expect(v.readOnly, v.reason).toBe(false);
      expect(v.kind, v.reason).toBe(expected);
    }
    expect(v.reason.length).toBeGreaterThan(0);
  });

  it('tells command lines from prose, search queries and addresses', () => {
    for (const s of ['ls ~', './build.sh', 'sudo apt update', 'git status', 'rm -rf ~/x', 'cat notes.txt | wc -l', '/usr/bin/env']) expect(looksLikeShellCommand(s), s).toBe(true);
    for (const s of ['AdaLovelace', 'Ada Lovelace', '"Ada Lovelace" site web', 'https://www.google.com', 'Hello world', 'Bonjour, voici le compte rendu.', '']) expect(looksLikeShellCommand(s), s).toBe(false);
  });
});

describe('a command is judged once, when it runs', () => {
  it('typing a command in a terminal never asks by itself; Enter judges the whole line', () => {
    // the owner's session: the model declared "shell" on both calls
    expect(detectSensitivity({ tool: 'type_text', text: 'ls ~', declared: 'shell', app: 'gnome-terminal', commands: { runs: [], typing: 'ls ~', terminal: true } })).toEqual([]);
    expect(detectSensitivity({ tool: 'press_key', combo: 'Enter', declared: 'shell', app: 'gnome-terminal', commands: { runs: ['ls ~'], terminal: true } })).toEqual([]);
    const rm = detectSensitivity({ tool: 'press_key', combo: 'Enter', declared: 'none', app: 'gnome-terminal', commands: { runs: ['rm -rf ~/scratch'], terminal: true } });
    expect(rm).toEqual([expect.objectContaining({ kind: 'delete', source: 'rule' })]);
    expect(rm[0]!.reason).toContain('rm -rf ~/scratch');
    // typing the same destructive command without Enter does not ask yet
    expect(detectSensitivity({ tool: 'type_text', text: 'rm -rf ~/scratch', app: 'gnome-terminal', commands: { runs: [], typing: 'rm -rf ~/scratch', terminal: true } })).toEqual([]);
  });
  it('the model may raise the level but never keep a "shell" the classifier cleared', () => {
    // a declared kind that is not about the command (sending) still counts
    expect(detectSensitivity({ tool: 'press_key', combo: 'Enter', declared: 'send-message', app: 'gnome-terminal', commands: { runs: ['ls'], terminal: true } }).map((f) => f.kind)).toEqual(['send-message']);
    // outside any command line, the declaration stands (a "Run" button the rules cannot read)
    expect(detectSensitivity({ tool: 'click', declared: 'shell', target: { role: 'button', name: 'Run', states: [] } }).map((f) => f.kind)).toEqual(['shell']);
  });
  it('Enter on a line nobody followed in a terminal asks as an unknown command', () => {
    expect(detectSensitivity({ tool: 'press_key', combo: 'Return', app: 'konsole', commands: { runs: [], unknown: true, terminal: true } })[0]?.kind).toBe('shell');
  });
  it('outside a terminal only severe commands count (a search for "ls ~" is not a command)', () => {
    expect(detectSensitivity({ tool: 'press_key', combo: 'Enter', app: 'firefox', commands: { runs: ['git commit -m x'], terminal: false } })).toEqual([]);
    expect(detectSensitivity({ tool: 'press_key', combo: 'Enter', app: 'firefox', commands: { runs: ['rm -rf ~'], terminal: false } })[0]?.kind).toBe('delete');
  });
});
