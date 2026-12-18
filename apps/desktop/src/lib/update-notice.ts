/**
 * "OpenDive was updated to X": when to say it. The app records the version it last started and
 * acknowledged in `lastSeenVersion` (settings); a different, newer running version is announced once.
 */
import { useEffect, useState } from 'react';
import { useSettings } from '@/settings/store';
import { getBuildInfo } from '@/lib/build-info';

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/;

/** SemVer order: -1, 0 or 1; null when one side is not a version. A pre-release sorts before its release. */
export function compareVersions(a: string, b: string): number | null {
  const x = SEMVER.exec(a);
  const y = SEMVER.exec(b);
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  const pa = x[4];
  const pb = y[4];
  if (pa === pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa < pb ? -1 : 1;
}

/**
 * - `none`: same version as last time (or nothing to say);
 * - `record`: a first run, or a downgrade: remember the version silently;
 * - `announce`: the app was updated since the user last saw it.
 * A profile that finished the setup assistant but has no recorded version comes from a release that did
 * not record it (0.1.x): that is an update too.
 */
export function updateDecision(lastSeen: string, current: string, onboardingDone: boolean): 'none' | 'record' | 'announce' {
  if (lastSeen === current) return 'none';
  if (lastSeen === '') return onboardingDone ? 'announce' : 'record';
  const order = compareVersions(current, lastSeen);
  if (order === null) return 'record';
  return order > 0 ? 'announce' : 'record';
}

export interface UpdateNotice {
  /** The version to announce, or null when there is nothing to say. */
  version: string | null;
  /** The user saw it (closed it or followed the link): never announce this version again. */
  acknowledge: () => void;
}

/** Panel hook. Waits for the settings to be loaded, so a stored value is never mistaken for a first run. */
export function useUpdateNotice(): UpdateNotice {
  const loaded = useSettings((s) => s.loaded);
  const lastSeen = useSettings((s) => s.settings.lastSeenVersion);
  const onboardingDone = useSettings((s) => s.settings.onboardingDone);
  const update = useSettings((s) => s.update);
  const current = getBuildInfo().version;
  const decision = loaded ? updateDecision(lastSeen, current, onboardingDone) : 'none';
  // Once announced it stays on screen until acknowledged, even though the decision is recomputed.
  const [announced, setAnnounced] = useState<string | null>(null);

  useEffect(() => {
    if (decision === 'record') {
      update({ lastSeenVersion: current });
    } else if (decision === 'announce') {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-shot latch on an external (settings) change
      setAnnounced(current);
    }
  }, [decision, current, update]);

  return {
    version: announced !== null && announced === current && lastSeen !== current ? announced : null,
    acknowledge: () => {
      setAnnounced(null);
      update({ lastSeenVersion: current });
    },
  };
}
