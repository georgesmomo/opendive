/* eslint-disable react-hooks/set-state-in-effect -- effects here sync a prop or an async result into local state (controlled inputs, async loads) */
import { useCallback, useEffect, useState } from 'react';
import type { Skill } from '@opendive/core';
import { errMessage } from './shell';
import { useServices } from './services';

/** The skills on disk (user + built-in), re-read on demand. */
export function useSkills() {
  const services = useServices();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    if (!services) return;
    setLoading(true);
    try {
      await services.registry.reload();
      setSkills(services.registry.all());
      setError(null);
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setLoading(false);
    }
  }, [services]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Re-derive the list without touching the disk (enabled flags follow the settings). */
  const refreshView = useCallback(() => {
    if (services) setSkills(services.registry.all());
  }, [services]);

  return { skills, loading, error, reload, refreshView, services };
}
