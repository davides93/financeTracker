import {
  clampProgressPct,
  formatAllocationAriaLabel,
  formatBudgetValueText,
} from './progressBarFormat.ts'
import type { AllocationSegment } from './progressBarFormat.ts'
import './ProgressBars.css'

export type AllocationBarProps = {
  segments: readonly AllocationSegment[]
  labelPrefix?: string
  emptyLabel?: string
  className?: string
}

export function AllocationBar({
  segments,
  labelPrefix = 'Ripartizione patrimonio',
  emptyLabel = 'Ripartizione patrimonio: nessun saldo positivo',
  className,
}: AllocationBarProps) {
  const activeSegments = segments.filter(
    (segment) => Number.isFinite(segment.pct) && segment.pct > 0,
  )
  const ariaLabel = formatAllocationAriaLabel(segments, labelPrefix, emptyLabel)
  const trackClassName = className ? `allocation-bar ${className}` : 'allocation-bar'

  return (
    <div className={trackClassName} role="img" aria-label={ariaLabel}>
      {activeSegments.map((segment) => (
        <div
          key={segment.id}
          aria-hidden="true"
          className={
            segment.className ? `allocation-segment ${segment.className}` : 'allocation-segment'
          }
          style={{
            width: `${segment.pct}%`,
            backgroundColor: segment.color,
          }}
        />
      ))}
    </div>
  )
}

export type BudgetProgressBarProps = {
  label: string
  pct: number
  fillColor: string
  overspent?: boolean
  className?: string
}

export function BudgetProgressBar({
  label,
  pct,
  fillColor,
  overspent = false,
  className,
}: BudgetProgressBarProps) {
  const clampedPct = clampProgressPct(pct)
  const valueText = formatBudgetValueText(clampedPct, overspent)
  const wrapClassName = className ? `budget-progress-wrap ${className}` : 'budget-progress-wrap'

  return (
    <div className={wrapClassName}>
      <div
        className="budget-progress-track"
        role="progressbar"
        aria-label={label}
        aria-valuenow={clampedPct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={valueText}
      >
        <div
          className={`budget-progress-fill${overspent ? ' overspent' : ''}`}
          style={{
            width: `${clampedPct}%`,
            backgroundColor: fillColor,
          }}
        />
      </div>
      <span className="budget-progress-pct">{clampedPct}%</span>
    </div>
  )
}
