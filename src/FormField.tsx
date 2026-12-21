import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import type { FieldErrors } from './useFieldErrors'
import './FormField.css'

export type FormFieldControlProps = {
  id: string
  'aria-invalid'?: true
  'aria-describedby'?: string
}

export function FormField({
  label,
  id,
  error,
  compact = false,
  hideLabel = false,
  className,
  children,
}: {
  label: string
  id?: string
  error?: string
  compact?: boolean
  hideLabel?: boolean
  className?: string
  children: (props: FormFieldControlProps) => ReactNode
}) {
  const generatedId = useId()
  const errorId = useId()
  const controlId = id ?? generatedId
  const controlProps: FormFieldControlProps = error
    ? { id: controlId, 'aria-invalid': true, 'aria-describedby': errorId }
    : { id: controlId }

  const classes = [
    'form-field',
    compact ? 'form-field-compact' : '',
    error ? 'form-field-invalid' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={classes}>
      <label htmlFor={controlId} className={hideLabel ? 'sr-only' : undefined}>
        {label}
      </label>
      {children(controlProps)}
      {error && (
        <p id={errorId} className="form-field-error">
          {error}
        </p>
      )}
    </div>
  )
}

export function FormErrorSummary({
  errors,
  fieldLabels,
  fieldId,
  submitCount,
  actionLabel = 'salvare',
}: {
  errors: FieldErrors
  fieldLabels: Record<string, string>
  fieldId: (field: string) => string
  submitCount: number
  actionLabel?: string
}) {
  const summaryRef = useRef<HTMLDivElement>(null)
  const entries = Object.entries(errors).filter(([, message]) => Boolean(message))

  useEffect(() => {
    if (submitCount > 0 && entries.length > 0) {
      summaryRef.current?.focus()
    }
  }, [submitCount, entries.length])

  if (entries.length === 0) return null

  const count = entries.length

  return (
    <div
      ref={summaryRef}
      role="alert"
      tabIndex={-1}
      className="form-error-summary"
    >
      <p className="form-error-summary-title">
        Controlla {count} {count === 1 ? 'campo' : 'campi'} prima di {actionLabel}:
      </p>
      <ul className="form-error-summary-list">
        {entries.map(([field, message]) => {
          const targetId = fieldId(field)
          const label = fieldLabels[field] ?? field
          return (
            <li key={field}>
              <a
                href={`#${targetId}`}
                onClick={event => {
                  event.preventDefault()
                  document.getElementById(targetId)?.focus()
                }}
              >
                {label}: {message}
              </a>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
