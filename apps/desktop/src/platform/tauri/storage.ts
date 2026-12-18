/** secrets / skills filesystem / history: Rust-owned storage. */
import type { AuditEntry, HistoryApi, SecretsApi, SessionRecord, SkillFileEntry, SkillsFsApi } from '@opendive/core';
import { invoke } from './ipc';

export function createSecretsApi(): SecretsApi {
  return {
    get: (name) => invoke<string | null>('secrets_get', { name }),
    set: (name, value) => invoke('secrets_set', { name, value }),
    delete: (name) => invoke('secrets_delete', { name }),
    backend: () => invoke<'keychain' | 'file'>('secrets_backend'),
  };
}

export function createSkillsFsApi(): SkillsFsApi {
  return {
    list: () => invoke<SkillFileEntry[]>('skills_list'),
    write: (id, skillMd) => invoke<SkillFileEntry>('skills_write', { id, skillMd }),
    delete: (id) => invoke('skills_delete', { id }),
    readResource: (id, relPath) => invoke<string>('skills_read_resource', { id, relPath }),
    import: (source) => invoke<string[]>('skills_import', { source }),
    userDir: () => invoke<string>('skills_user_dir'),
  };
}

export function createHistoryApi(): HistoryApi {
  return {
    appendAudit: (entry: AuditEntry) => invoke('history_append_audit', { entry }),
    audit: (query) => invoke<AuditEntry[]>('history_audit', { query }),
    upsertSession: (session: SessionRecord) => invoke('history_upsert_session', { session }),
    sessions: (query) => invoke<SessionRecord[]>('history_sessions', { query }),
    clear: () => invoke('history_clear'),
  };
}
