import { invoke, isTauri } from '@tauri-apps/api/core'

const key = 'orizzonte.private-ledger.v1' // Public localStorage identifier, not a credential. gitleaks:allow
const revKey = `${key}.rev`

export type VaultSnapshot = { envelope: string; revision: number }

let nativeValue: string | null = null
let nativeRevision: number | null = null
let ready = false
export const nativeStorage = isTauri()

function parseRevision(raw: string | null): number | null {
  if (raw === null) return null
  const parsed = Number(raw)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

function hasBrowserEnvelopeKey(): boolean {
  if (typeof localStorage.key === 'function' && typeof localStorage.length === 'number') {
    for (let i = 0; i < localStorage.length; i++) {
      if (localStorage.key(i) === key) return true
    }
    return false
  }
  return localStorage.getItem(key) !== null
}

function readBrowserRevision(): number | null {
  const rev = parseRevision(localStorage.getItem(revKey))
  if (rev !== null) return rev
  return hasBrowserEnvelopeKey() ? 1 : null
}

export async function initializeStorage() {
  if (nativeStorage) {
    const snapshot = await invoke<VaultSnapshot | null>('vault_read')
    nativeValue = snapshot?.envelope ?? null
    nativeRevision = snapshot?.revision ?? null
  }
  ready = true
}

export function readStorage() {
  if (!ready) throw new Error('Archivio non inizializzato.')
  return nativeStorage ? nativeValue : localStorage.getItem(key)
}
export function readRevision(): number | null {
  if (!ready) throw new Error('Archivio non inizializzato.')
  return nativeStorage ? nativeRevision : readBrowserRevision()
}

function assertExpectedBrowserRevision(expectedRevision: number | null) {
  if (readBrowserRevision() !== expectedRevision) {
    throw new Error('Archivio modificato in un’altra scheda. Blocca e riapri.')
  }
}

export async function writeStorage(expectedRevision: number | null, value: string): Promise<number> {
  if (nativeStorage) {
    const nextRevision = await invoke<number>('vault_write', { expectedRevision, value })
    nativeValue = value
    nativeRevision = nextRevision
    return nextRevision
  }
  assertExpectedBrowserRevision(expectedRevision)
  const nextRevision = (expectedRevision ?? 0) + 1
  // Browser localStorage cannot update two keys atomically across simultaneous tabs if an older
  // cached tab writes only `orizzonte.private-ledger.v1`. Keep the envelope write immediately
  // before the revision key update in one synchronous turn.
  localStorage.setItem(key, value)
  localStorage.setItem(revKey, String(nextRevision))
  return nextRevision
}

export async function clearStorage(expectedRevision: number | null) {
  if (nativeStorage) {
    await invoke('vault_clear', { expectedRevision })
    nativeValue = null
    nativeRevision = null
  } else {
    assertExpectedBrowserRevision(expectedRevision)
    localStorage.removeItem(key)
    localStorage.removeItem(revKey)
  }
}
