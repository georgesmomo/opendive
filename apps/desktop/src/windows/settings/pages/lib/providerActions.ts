/** Provider mutations on the settings store. They read the store at call time so they never act on stale lists. */
import { checkRoleBindings, defaultRolesFor, MODEL_ROLES, type ModelInfo, type ModelRole, type ProviderConfig, type RoleSettings } from '@opendive/core';
import { getSettingsStore } from '@/settings/store';

const state = () => getSettingsStore().getState();

export const currentProviders = (): ProviderConfig[] => state().settings.providers;

export function addProvider(p: ProviderConfig): void {
  state().update({ providers: [...currentProviders(), p] });
}

export function patchProvider(id: string, patch: Partial<ProviderConfig>): void {
  state().update({ providers: currentProviders().map((p) => (p.id === id ? cleanup({ ...p, ...patch }) : p)) });
}

/** Removes the provider and every role binding / fallback that points to it. */
export function removeProviderAndBindings(id: string): void {
  const { settings, update } = state();
  const roles = settings.roles;
  const keep = <T extends { providerId: string } | null>(b: T): T | null => (b && b.providerId === id ? null : b);
  const fallbacks: NonNullable<typeof roles.fallbacks> = {};
  for (const [k, list] of Object.entries(roles.fallbacks ?? {})) {
    const filtered = (list ?? []).filter((b) => b.providerId !== id);
    if (filtered.length) fallbacks[k as 'orchestrator'] = filtered;
  }
  update({
    providers: settings.providers.filter((p) => p.id !== id),
    roles: {
      orchestrator: keep(roles.orchestrator),
      vision: keep(roles.vision),
      fast: keep(roles.fast),
      realtime: keep(roles.realtime),
      stt: keep(roles.stt),
      tts: keep(roles.tts),
      fallbacks,
    },
  });
}

/**
 * Fills the roles with this provider's recommended models instead of leaving the choice blind.
 * A role is (re)filled when it is empty, points to a missing/disabled provider, or holds a model that
 * cannot play it (e.g. a realtime model as orchestrator). With `available` (live model list of this
 * provider), roles already bound to this provider whose model is not on the account are refreshed too.
 * Returns the roles that changed.
 */
export function applyProviderDefaults(provider: ProviderConfig, available?: ModelInfo[]): ModelRole[] {
  const { settings, update } = state();
  const roles = settings.roles;
  const providers = settings.providers.some((p) => p.id === provider.id) ? settings.providers : [...settings.providers, provider];
  const broken = new Set(checkRoleBindings({ providers, roles }).map((i) => i.role));
  const listed = available && available.length > 0 ? new Set(available.map((m) => m.id)) : null;
  const want = MODEL_ROLES.filter((r) => {
    const b = roles[r] as { providerId: string; model: string } | null;
    if (r === 'vision' && !b) return !roles.orchestrator; // null = "same as orchestrator": keep unless nothing is set yet
    if (!b) return true;
    const owner = providers.find((p) => p.id === b.providerId);
    if (!owner || !owner.enabled || broken.has(r)) return true;
    return !!listed && b.providerId === provider.id && !listed.has(b.model);
  });
  if (!want.length) return [];
  const fill = defaultRolesFor(provider, available, want.includes('vision') || want.includes('orchestrator') ? [...new Set<ModelRole>([...want, 'vision'])] : want);
  const patch: Record<string, unknown> = {};
  for (const r of want) {
    if (!(r in fill)) continue;
    const next = fill[r];
    const cur = roles[r] as Record<string, unknown> | null;
    // keep the user's per-role options (temperature, voice…) when only the model changes
    patch[r] = next && cur && cur.providerId === provider.id ? { ...cur, ...next } : next;
  }
  if (!Object.keys(patch).length) return [];
  update({ roles: patch as Partial<RoleSettings> });
  return Object.keys(patch) as ModelRole[];
}

/** Drops empty optional fields so the stored settings stay tidy. */
function cleanup(p: ProviderConfig): ProviderConfig {
  const out = { ...p };
  if (!out.baseUrl?.trim()) delete out.baseUrl;
  if (!out.apiKeyRef) delete out.apiKeyRef;
  if (!out.headers || Object.keys(out.headers).length === 0) delete out.headers;
  if (!out.extra || Object.keys(out.extra).length === 0) delete out.extra;
  return out;
}
