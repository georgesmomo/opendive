import { getPreset, type ConnectionTestResult, type ProviderConfig, type ProviderKind, type ProviderPreset, type SecretsApi } from '@opendive/core';

/** Unique provider id for a new provider of `kind`: `openai`, `openai-2`, ... */
export function newProviderId(kind: ProviderKind, existing: readonly ProviderConfig[]): string {
  const ids = new Set(existing.map((p) => p.id));
  if (!ids.has(kind)) return kind;
  for (let n = 2; ; n++) if (!ids.has(`${kind}-${n}`)) return `${kind}-${n}`;
}

/** Same as above, for a user-typed id. */
export function slugId(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export function createProvider(preset: ProviderPreset, existing: readonly ProviderConfig[]): ProviderConfig {
  const id = newProviderId(preset.kind, existing);
  const sameKind = existing.filter((p) => p.kind === preset.kind).length;
  const p: ProviderConfig = {
    id,
    kind: preset.kind,
    label: sameKind > 0 ? `${preset.label} ${sameKind + 1}` : preset.label,
    enabled: true,
  };
  if (preset.defaultBaseUrl) p.baseUrl = preset.defaultBaseUrl;
  return p;
}

/** Secret name generated for a provider. Never derived from the key itself. */
export function generateApiKeyRef(providerId: string): string {
  const rnd = Math.random().toString(36).slice(2, 8);
  return `apikey.${providerId}.${rnd}`;
}

/** Stores the key in the platform secret store; returns the `apiKeyRef` to put in the settings. */
export async function storeApiKey(secrets: SecretsApi, provider: ProviderConfig, key: string): Promise<string> {
  const ref = provider.apiKeyRef ?? generateApiKeyRef(provider.id);
  await secrets.set(ref, key.trim());
  return ref;
}

export async function removeApiKey(secrets: SecretsApi, provider: ProviderConfig): Promise<void> {
  if (provider.apiKeyRef) await secrets.delete(provider.apiKeyRef);
}

/** Speech-only kinds cannot be tested with a chat probe. */
export function isSpeechOnly(kind: ProviderKind): boolean {
  return kind === 'elevenlabs' || kind === 'deepgram' || kind === 'cartesia' || kind === 'local';
}

export const isLocalKind = (kind: ProviderKind): boolean => !!getPreset(kind)?.local;

/** Suggested `extra` keys per kind (shown as quick-add chips). */
export function extraKeysFor(kind: ProviderKind): string[] {
  switch (kind) {
    case 'azure-openai':
      return ['resourceName', 'deployment', 'apiVersion'];
    case 'bedrock':
      return ['region'];
    case 'vertex':
      return ['project', 'location'];
    default:
      return [];
  }
}

export type ErrorHint = 'invalidKey' | 'baseUrl' | 'unreachable' | 'unreachableLocal' | 'quota' | 'rate' | 'model' | 'missingKey' | 'generic';

/** Maps the already classified, user-presentable error text of `testConnection` to a next step. */
export function hintForError(error: string, kind: ProviderKind): ErrorHint {
  const e = error.toLowerCase();
  if (/needs an api key|no api key|add one in settings/.test(e)) return 'missingKey';
  if (/rejected the api key|api key.*(wrong|incorrect|invalid)|http 40[13]/.test(e)) return 'invalidKey';
  if (/404|base url/.test(e)) return 'baseUrl';
  if (/quota|credit|billing/.test(e)) return 'quota';
  if (/rate limit|429/.test(e)) return 'rate';
  if (/does not (know|accept) the model|model/.test(e) && !/unreachable/.test(e)) return 'model';
  if (/unreachable|reach|connect|network|dns|refused|did not answer|timed out|timeout|cors|tls/.test(e)) {
    return isLocalKind(kind) ? 'unreachableLocal' : 'unreachable';
  }
  return 'generic';
}

export function describeTest(r: ConnectionTestResult): { ok: boolean; latencyMs?: number; models?: number; error?: string } {
  return { ok: r.ok, latencyMs: r.latencyMs, models: r.models, error: r.error };
}
