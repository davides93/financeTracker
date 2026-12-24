import { useEffect, useId, useRef } from 'react'
import type { ReactNode } from 'react'
import './DestructiveConfirm.css'

export type DestructiveConfirmProps = {
  title: string
  description: ReactNode
  confirmLabel: string
  cancelLabel: string
  onConfirm: () => void
  onCancel: () => void
  busy?: boolean
  focusKey?: string | number
}

export function DestructiveConfirm({
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
  busy = false,
  focusKey,
}: DestructiveConfirmProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const descriptionId = useId()

  useEffect(() => {
    containerRef.current?.focus()
  }, [focusKey])

  return (
    <div
      ref={containerRef}
      role="region"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      tabIndex={-1}
      className="destructive-confirm"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) {
          event.preventDefault()
          event.stopPropagation()
          onCancel()
        }
      }}
    >
      <h3 id={titleId} className="destructive-confirm-title">
        {title}
      </h3>
      <div id={descriptionId} className="destructive-confirm-body">
        {description}
      </div>
      <div className="destructive-confirm-actions">
        <button
          type="button"
          className="connect destructive-confirm-submit"
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </button>
        <button
          type="button"
          className="quiet-button destructive-confirm-cancel"
          disabled={busy}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  )
}
