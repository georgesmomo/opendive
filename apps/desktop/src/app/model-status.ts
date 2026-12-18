import type { Settings } from '@opendive/core';

/** Is there an orchestrator model bound to an enabled provider? Drives the first-run state. */
export function hasConfiguredModel(settings: Settings): boolean {
  const b = settings.roles.orchestrator;
  if (!b) return false;
  const p = settings.providers.find((x) => x.id === b.providerId);
  return !!p && p.enabled && b.model.trim() !== '';
}
