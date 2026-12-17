import { readStorage, writeStorage } from './vaultStorage.ts'
import type { SavedValuation } from './RevolutValuation'
import type { RevolutSnapshot } from './RevolutInvestments'
import type { Report } from './portfolioReport'
export type CsvDelimiter = ',' | ';' | '\t'
export type CsvDateFormat = 'YYYY-MM-DD' | 'DD/MM/YYYY' | 'MM/DD/YYYY'
export type CsvNumberFormat = '1.234,56' | '1,234.56'
export type CsvColumnMapping = {
  date: string
  label: string
  amount?: string
  debit?: string
  credit?: string
  currency?: string
  fee?: string
  state?: string
  type?: string
  externalId?: string
}
export type SavedImportProfile = {
  delimiter: CsvDelimiter
  headerRow: number
  dateFormat: CsvDateFormat
  numberFormat: CsvNumberFormat
  defaultCurrency: 'EUR' | ''
  skipInvalidRows: boolean
  columns: CsvColumnMapping
}
export type ImportBatch = {
  id: string
  importedAt: string
  account: string
  fileName: string
  rowCount: number
  netCents: number
}
export type CategoryColorToken = 'forest' | 'sage' | 'amber' | 'terracotta' | 'slate' | 'plum' | 'teal' | 'ochre'
export type Category = {
  id: string
  name: string
  color?: CategoryColorToken
}
export type PayeeRule = {
  id: string
  keyword: string
  categoryId: string
}
export type CategoryBudget = {
  categoryId: string
  monthlyLimitCents: number
  rollover: boolean
  startMonth?: string
}
export type Account = { id: string; name: string; provider: string; opening: number }
export type Movement = {
  id: string
  account: string
  date: string
  label: string
  cents: number
  kind: 'income' | 'expense' | 'transfer'
  importBatchId?: string
  categoryId?: string
}
export type SharedExpense = { id: string; label: string; cents: number; payer: 'me' | 'other' }
export type Space = { id: string; name: string; member: string; expenses: SharedExpense[] }
export type Ledger = {
  accounts: Account[]
  movements: Movement[]
  spaces: Space[]
  portfolio?: Report
  revolutInvestments?: RevolutSnapshot
  revolutValuation?: SavedValuation
  importMappings?: Record<string, SavedImportProfile>
  importBatches?: ImportBatch[]
  categories?: Category[]
  payeeRules?: PayeeRule[]
  budgets?: CategoryBudget[]
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const ENCODE_CHUNK_BYTES = 12_288 // Multiple of 3 bytes so intermediate btoa chunks emit no '=' padding.
const DECODE_CHUNK_CHARS = 16_384 // Multiple of 4 base64 characters.
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/
const INVALID_FORMAT_ERROR = 'Formato archivio non valido.'

type DecodedEnvelope = { salt: Uint8Array<ArrayBuffer>; iv: Uint8Array<ArrayBuffer>; data: Uint8Array<ArrayBuffer> }

function encodeBase64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += ENCODE_CHUNK_BYTES) {
    const chunk = bytes.subarray(offset, offset + ENCODE_CHUNK_BYTES)
    chunks.push(btoa(String.fromCharCode.apply(null, chunk as unknown as number[])))
  }
  return chunks.join('')
}

function decodeBase64(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length % 4 !== 0 || !BASE64_PATTERN.test(value)) {
    throw new Error(INVALID_FORMAT_ERROR)
  }
  if (value.length === 0) return new Uint8Array(0)
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  const output = new Uint8Array((value.length / 4) * 3 - padding)
  let outOffset = 0
  for (let offset = 0; offset < value.length; offset += DECODE_CHUNK_CHARS) {
    const binary = atob(value.slice(offset, offset + DECODE_CHUNK_CHARS))
    for (let i = 0; i < binary.length; i++) output[outOffset++] = binary.charCodeAt(i)
  }
  return output
}

function decodeByteArray(value: unknown): Uint8Array<ArrayBuffer> {
  if (!Array.isArray(value)) throw new Error(INVALID_FORMAT_ERROR)
  const bytes = new Uint8Array(value.length)
  for (let i = 0; i < value.length; i++) {
    const n = value[i]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 255) {
      throw new Error(INVALID_FORMAT_ERROR)
    }
    bytes[i] = n
  }
  return bytes
}

function parseEnvelope(source: string): DecodedEnvelope {
  const parsed: unknown = JSON.parse(source)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(INVALID_FORMAT_ERROR)
  }
  const record = parsed as Record<string, unknown>
  let envelope: DecodedEnvelope
  if ('v' in record && record.v !== undefined) {
    if (record.v !== 2) throw new Error(INVALID_FORMAT_ERROR)
    envelope = {
      salt: decodeBase64(record.salt),
      iv: decodeBase64(record.iv),
      data: decodeBase64(record.data),
    }
  } else {
    envelope = {
      salt: decodeByteArray(record.salt),
      iv: decodeByteArray(record.iv),
      data: decodeByteArray(record.data),
    }
  }
  if (envelope.salt.byteLength !== 16 || envelope.iv.byteLength !== 12 || envelope.data.byteLength < 16) {
    throw new Error(INVALID_FORMAT_ERROR)
  }
  return envelope
}

export const emptyLedger: Ledger = { accounts: [], movements: [], spaces: [] }
export const hasVault = () => readStorage() !== null

export const encryptedBackup = () => readStorage()

export async function unlockVault(password: string, backup?: string) {
  const raw = readStorage()
  if (backup && raw !== null) throw new Error('Ripristino disponibile solo su un profilo senza archivio.')
  const source = backup ?? raw
  const stored = source ? parseEnvelope(source) : undefined
  const salt = stored ? stored.salt : crypto.getRandomValues(new Uint8Array(16))
  const saltBase64 = encodeBase64(salt)
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
  const ledger = stored ? JSON.parse(decoder.decode(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: stored.iv }, key, stored.data,
  ))) as Ledger : emptyLedger
  if (!Array.isArray(ledger.accounts) || !Array.isArray(ledger.movements) || !Array.isArray(ledger.spaces)) {
    throw new Error(INVALID_FORMAT_ERROR)
  }
  let revision = raw
  let currentLedger = ledger
  async function save(next: Ledger, previous: Ledger = currentLedger) {
    if (previous !== currentLedger) throw new Error('Archivio aggiornato durante l’operazione. Riprova.')
    const expected = revision
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(next)))
    if (readStorage() !== expected) throw new Error('Archivio modificato in un’altra scheda. Blocca e riapri.')
    const serialized = JSON.stringify({ v: 2, salt: saltBase64, iv: encodeBase64(iv), data: encodeBase64(new Uint8Array(data)) })
    await writeStorage(expected, serialized)
    revision = serialized
    currentLedger = next
  }
  if (!stored || backup) await save(ledger)
  return { ledger, save }
}
