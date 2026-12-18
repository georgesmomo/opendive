import type { UsageTotals } from '@/app/transcript';

const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const formatTokens = (n: number): string => (n < 1000 ? String(n) : compact.format(n));

export function formatCost(usd: number | undefined): string | null {
  if (usd === undefined) return null;
  if (usd === 0) return '$0';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

export const formatBytes = (b: number): string =>
  b < 1024 ? `${b} B` : b < 1024 * 1024 ? `${Math.round(b / 1024)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;

export function usageParts(u: UsageTotals): { calls: number; input: string; output: string; cost: string | null } {
  return { calls: u.calls, input: formatTokens(u.inputTokens), output: formatTokens(u.outputTokens), cost: formatCost(u.costUsd) };
}
