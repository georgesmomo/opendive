import type { UsageTotals } from '@/app/transcript';
import { fmtBytes, fmtCompact, fmtCost, fmtDuration } from '@/i18n/format';

/** Token counts, compact, in the interface language. */
export const formatTokens = (n: number): string => fmtCompact(n);

/** US dollars in the interface language ("$0.0042", "0,0042 $"); null when unknown. */
export const formatCost = (usd: number | undefined): string | null => fmtCost(usd);

export const formatDuration = (ms: number): string => fmtDuration(ms);

export const formatBytes = (b: number): string => fmtBytes(b);

export function usageParts(u: UsageTotals): { calls: number; input: string; output: string; cost: string | null } {
  return { calls: u.calls, input: formatTokens(u.inputTokens), output: formatTokens(u.outputTokens), cost: formatCost(u.costUsd) };
}
