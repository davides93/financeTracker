import { invoke, isTauri } from '@tauri-apps/api/core'
const key = 'orizzonte.private-ledger.v1' // Public localStorage identifier, not a credential. gitleaks:allow

type NativeSnapshot = { envelope: string; revision: number }

/**
 * What a save must still find in storage. The desktop database counts every write and never starts over,
 * so its number is enough. In the browser the stored value itself is the reference: a separate counter
 * would restart after a reset and would miss the saves of tabs running an older version.
 */
export type StorageRevision = number | string | null

let nativeValue: string | null = null
let nativeRevision: number | null = null
let ready = false
export const nativeStorage = isTauri()

export type StorageErrorKind = 'concurrent-modification' | 'storage-failure'

export class StorageError extends Error {
  readonly kind: StorageErrorKind
  constructor(kind: StorageErrorKind, message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'StorageError'
    this.kind = kind
  }
}

function classifyNativeError(err: unknown): StorageError {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : ''
  if (message.includes('modificato')) {
    return new StorageError(
      'concurrent-modification',
      'Archivio modificato in un’altra sessione. Chiudi e riapri l’app.',
      { cause: err },
    )
  }
  return new StorageError(
    'storage-failure',
    message || 'Impossibile aggiornare l’archivio nel database locale.',
    { cause: err },
  )
}

export async function initializeStorage() {
  if (nativeStorage) {
    const snapshot = await invoke<NativeSnapshot | null>('vault_read')
    nativeValue = snapshot?.envelope ?? null
    nativeRevision = snapshot?.revision ?? null
  }
  ready = true
}
export function readStorage() {
  if (!ready) throw new Error('Archivio non inizializzato.')
  return nativeStorage ? nativeValue : localStorage.getItem(key)
}
export function readRevision(): StorageRevision {
  if (!ready) throw new Error('Archivio non inizializzato.')
  return nativeStorage ? nativeRevision : localStorage.getItem(key)
}
function assertExpectedBrowserValue(expected: StorageRevision) {
  if (localStorage.getItem(key) !== expected) {
    throw new StorageError(
      'concurrent-modification',
      'Archivio modificato in un’altra scheda. Blocca e riapri.',
    )
  }
}
export async function writeStorage(
  expected: StorageRevision,
  value: string,
): Promise<StorageRevision> {
  if (nativeStorage) {
    try {
      const revision = await invoke<number>('vault_write', { expectedRevision: expected, value })
      nativeValue = value
      nativeRevision = revision
      return revision
    } catch (err) {
      throw classifyNativeError(err)
    }
  } else {
    assertExpectedBrowserValue(expected)
    try {
      localStorage.setItem(key, value)
      return value
    } catch (cause) {
      throw new StorageError(
        'storage-failure',
        'Impossibile salvare l’archivio: spazio del browser esaurito o archiviazione bloccata.',
        { cause },
      )
    }
  }
}
export async function clearStorage(expected: StorageRevision) {
  if (nativeStorage) {
    try {
      await invoke('vault_clear', { expectedRevision: expected })
      nativeValue = null
      nativeRevision = null
    } catch (err) {
      throw classifyNativeError(err)
    }
  } else {
    assertExpectedBrowserValue(expected)
    try {
      localStorage.removeItem(key)
    } catch (cause) {
      throw new StorageError(
        'storage-failure',
        'Impossibile eliminare l’archivio locale dal browser.',
        { cause },
      )
    }
  }
}
