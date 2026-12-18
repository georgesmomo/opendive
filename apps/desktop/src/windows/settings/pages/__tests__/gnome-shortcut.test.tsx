import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';

// The native shell is mocked: these tests must never write the real GNOME settings.
const shell = vi.hoisted(() => ({
  gnomeShortcut: vi.fn(),
  osInfo: vi.fn(),
  shortcuts: { status: vi.fn(), bindPortal: vi.fn() },
}));
vi.mock('../lib/shell', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getShell: async () => shell,
}));

import { ShortcutsPage } from '../ShortcutsPage';
import { setup } from './helpers';

function wayland(installed: boolean) {
  shell.osInfo.mockResolvedValue({ platform: 'linux', version: '1', sessionType: 'wayland', nativeBackend: 'gnome-wayland' });
  shell.shortcuts.status.mockResolvedValue({ cliHint: 'opendive --toggle', grabsLimitedToXwayland: true, portal: { available: false, bound: [] } });
  shell.gnomeShortcut.mockImplementation(async (action: string, accel?: string) => {
    if (action === 'install') return { installed: true, binding: '<Control>space', command: `opendive --toggle (${accel})` };
    if (action === 'remove') return { installed: false };
    return installed ? { installed: true, binding: '<Control>space' } : { installed: false };
  });
}

describe('GNOME shortcut action (Shortcuts page)', () => {
  it('only reads the status until the user clicks, then installs with the panel accelerator and can remove', async () => {
    shell.gnomeShortcut.mockReset();
    wayland(false);
    const h = setup();
    h.platform.system.os = vi.fn(async () => ({ platform: 'linux', version: '1', sessionType: 'wayland' })) as never;
    h.show(<ShortcutsPage />);

    const add = await screen.findByRole('button', { name: /Add a GNOME shortcut for the panel \(/ });
    // Explanations for the Wayland limits are visible.
    expect(screen.getByText(/Pressing Escape twice does not stop the agent/)).toBeInTheDocument();
    expect(screen.getByText(/Push-to-talk cannot be bound this way/)).toBeInTheDocument();
    // Nothing was installed automatically.
    expect(shell.gnomeShortcut.mock.calls.every((c) => c[0] === 'status')).toBe(true);

    await h.user.click(add);
    await waitFor(() => expect(shell.gnomeShortcut).toHaveBeenCalledWith('install', h.settings().shortcuts.togglePanel));
    expect(await screen.findByText(/GNOME shortcut active/)).toBeInTheDocument();

    await h.user.click(screen.getByRole('button', { name: 'Remove the GNOME shortcut' }));
    await waitFor(() => expect(shell.gnomeShortcut).toHaveBeenCalledWith('remove', undefined));
    expect(await screen.findByText('No GNOME shortcut for the panel yet.')).toBeInTheDocument();
  });

  it('shows install failures', async () => {
    shell.gnomeShortcut.mockReset();
    wayland(false);
    shell.gnomeShortcut.mockImplementation(async (action: string) => {
      if (action === 'install') throw new Error('gsettings: schema not installed');
      return { installed: false };
    });
    const h = setup();
    h.platform.system.os = vi.fn(async () => ({ platform: 'linux', version: '1', sessionType: 'wayland' })) as never;
    h.show(<ShortcutsPage />);
    await h.user.click(await screen.findByRole('button', { name: /Add a GNOME shortcut for the panel/ }));
    expect(await screen.findByText(/could not be changed: gsettings: schema not installed/)).toBeInTheDocument();
  });
});
