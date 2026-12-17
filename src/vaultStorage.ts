import { invoke, isTauri } from '@tauri-apps/api/core'
const key = 'orizzonte.private-ledger.v1' // Public localStorage identifier, not a credential. gitleaks:allow
let nativeValue: string | null = null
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
    return new StorageError('concurrent-modification', 'Archivio modificato in un’altra sessione. Chiudi e riapri l’app.', { cause: err })
  }
  return new StorageError('storage-failure', message || 'Impossibile aggiornare l’archivio nel database locale.', { cause: err })
}

export async function initializeStorage() {
  if (nativeStorage) nativeValue = await invoke<string | null>('vault_read')
  ready = true
}
export function readStorage() {
  if (!ready) throw new Error('Archivio non inizializzato.')
  return nativeStorage ? nativeValue : localStorage.getItem(key)
}
export async function writeStorage(expected: string | null, value: string) {
  if (nativeStorage) {
    try {
      await invoke('vault_write', { expected, value })
      nativeValue = value
    } catch (err) {
      throw classifyNativeError(err)
    }
  } else {
    if (localStorage.getItem(key) !== expected) {
      throw new StorageError('concurrent-modification', 'Archivio modificato in un’altra scheda. Blocca e riapri.')
    }
    try {
      localStorage.setItem(key, value)
    } catch (cause) {
      throw new StorageError('storage-failure', 'Impossibile salvare l’archivio: spazio del browser esaurito o archiviazione bloccata.', { cause })
    }
  }
}
export async function clearStorage(expected: string | null) {
  if (nativeStorage) {
    try {
      await invoke('vault_clear', { expected })
      nativeValue = null
    } catch (err) {
      throw classifyNativeError(err)
    }
  } else {
    if (localStorage.getItem(key) !== expected) {
      throw new StorageError('concurrent-modification', 'Archivio modificato in un’altra scheda. Ricarica prima di riprovare.')
    }
    try {
      localStorage.removeItem(key)
    } catch (cause) {
      throw new StorageError('storage-failure', 'Impossibile eliminare l’archivio locale dal browser.', { cause })
    }
  }
}
