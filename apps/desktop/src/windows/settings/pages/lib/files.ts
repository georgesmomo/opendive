/** Save / pick text files: Tauri dialog + fs plugins when available, download / upload in a browser. */
import { isTauri } from '@/app/window-kind';

export interface PickedFile {
  name: string;
  text: string;
}

function browserDownload(name: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Resolves false when the user cancelled. */
export async function saveTextFile(name: string, text: string, mime = 'application/json'): Promise<boolean> {
  if (isTauri()) {
    try {
      const dialog = await import('@tauri-apps/plugin-dialog');
      const fs = await import('@tauri-apps/plugin-fs');
      const path = await dialog.save({ defaultPath: name });
      if (!path) return false;
      await fs.writeTextFile(path, text);
      return true;
    } catch (e) {
      console.warn('[settings] native save failed, falling back to a download', e);
    }
  }
  browserDownload(name, text, mime);
  return true;
}

/** Resolves null when the user cancelled. */
export async function pickTextFile(accept = '.json,application/json'): Promise<PickedFile | null> {
  if (isTauri()) {
    try {
      const dialog = await import('@tauri-apps/plugin-dialog');
      const fs = await import('@tauri-apps/plugin-fs');
      const path = await dialog.open({ multiple: false, directory: false });
      if (!path || Array.isArray(path)) return null;
      return { name: String(path).split(/[\\/]/).pop() ?? 'file', text: await fs.readTextFile(String(path)) };
    } catch (e) {
      console.warn('[settings] native open failed, falling back to an upload', e);
    }
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      void f.text().then((text) => resolve({ name: f.name, text }));
    };
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** Native folder / zip picker for skill import. `null` when cancelled or not in Tauri. */
export async function pickPath(kind: 'folder' | 'zip'): Promise<string | null> {
  if (!isTauri()) return null;
  try {
    const dialog = await import('@tauri-apps/plugin-dialog');
    const r = await dialog.open(
      kind === 'folder' ? { directory: true, multiple: false } : { directory: false, multiple: false, filters: [{ name: 'Zip', extensions: ['zip'] }] },
    );
    return r && !Array.isArray(r) ? String(r) : null;
  } catch {
    return null;
  }
}
