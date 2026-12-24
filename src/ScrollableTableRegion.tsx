import type { ReactNode } from 'react'

type AccessibleNameProps =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-labelledby': string; 'aria-label'?: string }

export type ScrollableTableRegionProps = AccessibleNameProps & {
  children: ReactNode
  className?: string
}

export function ScrollableTableRegion({
  children,
  className,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: ScrollableTableRegionProps) {
  return (
    <div
      className={className ? `csv-table-scroll ${className}` : 'csv-table-scroll'}
      role="region"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      {children}
    </div>
  )
}
