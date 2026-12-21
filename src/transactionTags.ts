import type { Movement } from './ledgerVault.ts'

export const MAX_MOVEMENT_NOTES_LENGTH = 500

const HASHTAG_TOKEN_RE = /(?:^|(?<=[\s(,;:.]))#([\p{L}\p{N}][\p{L}\p{N}_-]{0,49})/gu
const SINGLE_TAG_RE = /^#?([\p{L}\p{N}][\p{L}\p{N}_-]{0,49})$/u

export type TagColorVariant = 'emerald' | 'amber' | 'indigo' | 'sky' | 'plum'

const TAG_COLOR_VARIANTS: readonly TagColorVariant[] = ['emerald', 'amber', 'indigo', 'sky', 'plum']

export function normalizeMovementNotes(raw?: string): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.length > MAX_MOVEMENT_NOTES_LENGTH) {
    throw new Error(`Le note possono contenere al massimo ${MAX_MOVEMENT_NOTES_LENGTH} caratteri.`)
  }
  return trimmed
}

export function normalizeTag(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const match = SINGLE_TAG_RE.exec(trimmed)
  if (!match) return null
  return `#${match[1].toLowerCase()}`
}

export function extractTags(notes?: string): string[] {
  if (!notes) return []
  const seen = new Set<string>()
  const tags: string[] = []
  HASHTAG_TOKEN_RE.lastIndex = 0
  for (const match of notes.matchAll(HASHTAG_TOKEN_RE)) {
    const normalized = `#${match[1].toLowerCase()}`
    if (!seen.has(normalized)) {
      seen.add(normalized)
      tags.push(normalized)
    }
  }
  return tags
}

export function splitNotesAndTags(notes?: string): { text: string; tags: string[] } {
  if (!notes) return { text: '', tags: [] }
  const tags = extractTags(notes)
  if (tags.length === 0) return { text: notes.trim(), tags }
  const text = notes
    .replace(HASHTAG_TOKEN_RE, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return { text, tags }
}

export function collectLedgerTags(movements: readonly Movement[] = []): string[] {
  const counts = new Map<string, number>()
  for (const movement of movements) {
    if (!movement.notes) continue
    for (const tag of extractTags(movement.notes)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1)
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([tag]) => tag)
}

export function buildTagSuggestions(currentValue: string, existingTags: readonly string[]): string[] {
  if (existingTags.length === 0) return []
  const match = /(^|[\s(,;:.])#([\p{L}\p{N}_-]*)$/u.exec(currentValue)
  if (!match) {
    const trimmed = currentValue.trim()
    if (!trimmed) return [...existingTags]
    const prefix = currentValue.endsWith(' ') ? currentValue : `${currentValue} `
    const alreadyPresent = new Set(extractTags(currentValue))
    return existingTags
      .filter(tag => !alreadyPresent.has(tag))
      .map(tag => `${prefix}${tag}`)
  }
  const partial = `#${match[2].toLowerCase()}`
  const prefix = currentValue.slice(0, match.index + match[1].length)
  return existingTags
    .filter(tag => tag.startsWith(partial))
    .map(tag => `${prefix}${tag}`)
}

export function getTagColorVariant(tag: string): TagColorVariant {
  let hash = 0
  for (let i = 0; i < tag.length; i++) {
    hash = ((hash << 5) - hash + tag.charCodeAt(i)) | 0
  }
  return TAG_COLOR_VARIANTS[Math.abs(hash) % TAG_COLOR_VARIANTS.length]
}
