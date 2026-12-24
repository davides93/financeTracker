export type AllocationSegment = {
  id: string
  label: string
  pct: number
  formattedAmount: string
  color: string
  className?: string
}

export function clampProgressPct(pct: number): number {
  if (!Number.isFinite(pct)) return 0
  return Math.min(100, Math.max(0, Math.round(pct)))
}

export function formatAllocationPct(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0%'
  if (pct < 1) return '<1%'
  return `${Math.round(pct)}%`
}

export function formatAllocationAriaLabel(
  segments: readonly AllocationSegment[],
  labelPrefix = 'Ripartizione patrimonio',
  emptyLabel = 'Ripartizione patrimonio: nessun saldo positivo',
): string {
  const active = segments.filter((segment) => Number.isFinite(segment.pct) && segment.pct > 0)
  if (active.length === 0) return emptyLabel
  const details = active
    .map(
      (segment) =>
        `${segment.label} ${formatAllocationPct(segment.pct)} (${segment.formattedAmount})`,
    )
    .join(', ')
  return `${labelPrefix}: ${details}`
}

export function formatBudgetValueText(pct: number, overspent: boolean): string | undefined {
  if (!overspent) return undefined
  return `${clampProgressPct(pct)}% (budget superato)`
}
