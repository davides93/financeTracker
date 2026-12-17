import { useEffect, useRef, useState } from 'react'

export type LiveStatusPoliteness = 'polite' | 'assertive'

export type LiveStatusProps = {
  message: string
  politeness?: LiveStatusPoliteness
  visuallyHidden?: boolean
  announcementKey?: number
  className?: string
}

const REPEAT_ANNOUNCEMENT_DELAY_MS = 20

export function LiveStatus({
  message,
  politeness = 'polite',
  visuallyHidden = false,
  announcementKey,
  className,
}: LiveStatusProps) {
  const [suppressedKey, setSuppressedKey] = useState<number | null>(null)
  const prevRef = useRef<{ message: string; key: number | undefined }>({
    message,
    key: announcementKey,
  })

  useEffect(() => {
    const prev = prevRef.current
    prevRef.current = { message, key: announcementKey }

    if (
      !message ||
      announcementKey === undefined ||
      prev.message !== message ||
      prev.key === announcementKey
    ) {
      return
    }

    setSuppressedKey(announcementKey)
    const timer = window.setTimeout(() => {
      setSuppressedKey(current => (current === announcementKey ? null : current))
    }, REPEAT_ANNOUNCEMENT_DELAY_MS)

    return () => window.clearTimeout(timer)
  }, [message, announcementKey])

  const displayedMessage =
    announcementKey !== undefined && suppressedKey === announcementKey ? '' : message
  const role = politeness === 'assertive' ? 'alert' : 'status'
  const resolvedClassName = visuallyHidden || !message ? 'sr-only' : className

  return (
    <p
      role={role}
      aria-live={politeness}
      aria-atomic="true"
      className={resolvedClassName}
    >
      {displayedMessage}
    </p>
  )
}
