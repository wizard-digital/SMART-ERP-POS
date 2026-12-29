import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../utils/api';
import {
  DEFAULT_HISTORY_PROFILE,
  resolveHistoryProfile,
  type HistoryFamilyId,
  type HistoryProfileId,
  type ResolvedHistoryProfile,
} from '@shared/inventory';
import type { OperationalSettings } from '../../../shared/types/systemSettings';

/**
 * Tenant history profile from system settings (visibility mask).
 */
export function useHistoryProfile(): {
  resolved: ResolvedHistoryProfile;
  isLoading: boolean;
  profile: HistoryProfileId;
  families: HistoryFamilyId[] | null;
} {
  const { data, isLoading } = useQuery({
    queryKey: ['systemSettings', 'operational'],
    queryFn: async () => {
      const res = await api.get<{ success: boolean; data: OperationalSettings }>('/system-settings/operational');
      return res.data.data;
    },
    staleTime: 30_000,
  });

  const profile = (data?.historyProfile ?? DEFAULT_HISTORY_PROFILE) as HistoryProfileId;
  const families = (data?.historyFamilies ?? null) as HistoryFamilyId[] | null;

  const resolved = useMemo(
    () => resolveHistoryProfile(profile, families),
    [profile, families],
  );

  return { resolved, isLoading, profile, families };
}
