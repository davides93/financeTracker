const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/
const HAS_TIME_ZONE_RE = /(?:Z|[+-]\d{2}:?\d{2})$/

const italianDateFormatter = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  timeZone: 'UTC',
})

const italianDateTimeFormatter = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function parseValidUtcDate(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (
    !Number.isFinite(+date) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null
  }
  return date
}

export function formatItalianDate(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''

  const dateMatch = ISO_DATE_RE.exec(trimmed)
  if (dateMatch) {
    const parsed = parseValidUtcDate(
      Number(dateMatch[1]),
      Number(dateMatch[2]),
      Number(dateMatch[3]),
    )
    return parsed ? italianDateFormatter.format(parsed) : trimmed
  }

  const dateTimeMatch = ISO_DATETIME_RE.exec(trimmed)
  if (dateTimeMatch) {
    const validCalendarDate = parseValidUtcDate(
      Number(dateTimeMatch[1]),
      Number(dateTimeMatch[2]),
      Number(dateTimeMatch[3]),
    )
    if (!validCalendarDate) return trimmed
    const parsed = new Date(trimmed)
    if (!Number.isFinite(+parsed)) return trimmed
    // Without a time zone the day is the written one, whatever the time zone of the device.
    return italianDateFormatter.format(HAS_TIME_ZONE_RE.test(trimmed) ? parsed : validCalendarDate)
  }

  return trimmed
}

export function formatItalianDateTime(value: string): string {
  const trimmed = value.trim()
  if (!trimmed) return ''

  const dateTimeMatch = ISO_DATETIME_RE.exec(trimmed)
  if (dateTimeMatch) {
    const validCalendarDate = parseValidUtcDate(
      Number(dateTimeMatch[1]),
      Number(dateTimeMatch[2]),
      Number(dateTimeMatch[3]),
    )
    if (!validCalendarDate) return trimmed
    const parsed = new Date(trimmed)
    return Number.isFinite(+parsed) ? italianDateTimeFormatter.format(parsed) : trimmed
  }

  const dateMatch = ISO_DATE_RE.exec(trimmed)
  if (dateMatch) {
    const parsed = parseValidUtcDate(
      Number(dateMatch[1]),
      Number(dateMatch[2]),
      Number(dateMatch[3]),
    )
    return parsed ? italianDateFormatter.format(parsed) : trimmed
  }

  return trimmed
}
