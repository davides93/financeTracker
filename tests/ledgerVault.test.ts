import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import { encryptedBackup, hasVault, resetVault, unlockVault, VaultError } from '../src/ledgerVault.ts'

const store = new Map<string, string>()
let failWrites = false

const mockLocalStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (failWrites) throw new DOMException('QuotaExceededError', 'QuotaExceededError')
    store.set(key, value)
  },
  removeItem: (key: string) => {
    if (failWrites) throw new DOMException('SecurityError', 'SecurityError')
    store.delete(key)
  },
  clear: () => { store.clear() },
  key: (index: number) => [...store.keys()][index] ?? null,
  get length() { return store.size },
}

Object.defineProperty(globalThis, 'localStorage', { value: mockLocalStorage, configurable: true })

beforeEach(async () => {
  failWrites = false
  store.clear()
  await initializeStorage()
})

test('creates, saves, and unlocks a vault with the right passphrase, and throws wrong-passphrase on mismatch', async () => {
  assert.equal(hasVault(), false)
  const created = await unlockVault('passphrase-di-prova-123')
  assert.equal(hasVault(), true)
  const updatedLedger = {
    ...created.ledger,
    accounts: [{ id: 'a1', name: 'Conto Principale', provider: 'ING', opening: 125000 }],
  }
  await created.save(updatedLedger, created.ledger)

  const reopened = await unlockVault('passphrase-di-prova-123')
  assert.equal(reopened.ledger.accounts.length, 1)
  assert.equal(reopened.ledger.accounts[0].name, 'Conto Principale')

  await assert.rejects(
    () => unlockVault('passphrase-sbagliata-999'),
    (err: unknown) => err instanceof VaultError && err.code === 'wrong-passphrase',
  )
})

test('throws typed invalid-json and invalid-schema errors without overwriting existing vault', async () => {
  const created = await unlockVault('passphrase-originale-123')
  await created.save({
    ...created.ledger,
    accounts: [{ id: 'a1', name: 'Originale', provider: 'ING', opening: 5000 }],
  }, created.ledger)
  const originalRaw = encryptedBackup()
  assert.ok(originalRaw)

  await assert.rejects(
    () => unlockVault('passphrase-originale-123', '{not-json', { replace: true }),
    (err: unknown) => err instanceof VaultError && err.code === 'invalid-json',
  )
  assert.equal(encryptedBackup(), originalRaw)

  await assert.rejects(
    () => unlockVault('passphrase-originale-123', JSON.stringify({ hello: 'world' }), { replace: true }),
    (err: unknown) => err instanceof VaultError && err.code === 'invalid-json',
  )
  assert.equal(encryptedBackup(), originalRaw)

  // Create a valid encrypted envelope whose decrypted payload has an invalid ledger schema
  const encoder = new TextEncoder()
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const material = await crypto.subtle.importKey('raw', encoder.encode('passphrase-backup-1234'), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  )
  const encryptedBadSchema = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(JSON.stringify({ accounts: 'not-an-array' })),
  )
  const badSchemaBackup = JSON.stringify({ salt: [...salt], iv: [...iv], data: [...new Uint8Array(encryptedBadSchema)] })

  await assert.rejects(
    () => unlockVault('passphrase-backup-1234', badSchemaBackup, { replace: true }),
    (err: unknown) => err instanceof VaultError && err.code === 'invalid-schema',
  )
  assert.equal(encryptedBackup(), originalRaw)
})

test('blocks backup restore over existing vault unless replace is true, validates before overwriting, and supports resetVault', async () => {
  // Build a backup encrypted with passphrase B
  const backupVault = await unlockVault('passphrase-backup-valido')
  await backupVault.save({
    ...backupVault.ledger,
    accounts: [{ id: 'b1', name: 'Conto Ripristinato', provider: 'Revolut', opening: 42000 }],
  }, backupVault.ledger)
  const backupPayload = encryptedBackup()
  assert.ok(backupPayload)

  // Reset and create a different local vault with passphrase A
  await resetVault()
  assert.equal(hasVault(), false)

  const localVault = await unlockVault('passphrase-locale-esistente')
  await localVault.save({
    ...localVault.ledger,
    accounts: [{ id: 'l1', name: 'Conto Locale', provider: 'ING', opening: 1000 }],
  }, localVault.ledger)
  const localRaw = encryptedBackup()
  assert.ok(localRaw)

  // Without replace: true -> backup-conflict
  await assert.rejects(
    () => unlockVault('passphrase-backup-valido', backupPayload),
    (err: unknown) => err instanceof VaultError && err.code === 'backup-conflict',
  )
  assert.equal(encryptedBackup(), localRaw)

  // With replace: true and wrong passphrase -> wrong-passphrase, local storage unchanged
  await assert.rejects(
    () => unlockVault('passphrase-errata-backup', backupPayload, { replace: true }),
    (err: unknown) => err instanceof VaultError && err.code === 'wrong-passphrase',
  )
  assert.equal(encryptedBackup(), localRaw)

  // With replace: true and right passphrase -> replaces storage and unlocks restored ledger
  const restored = await unlockVault('passphrase-backup-valido', backupPayload, { replace: true })
  assert.equal(restored.ledger.accounts.length, 1)
  assert.equal(restored.ledger.accounts[0].name, 'Conto Ripristinato')
  assert.notEqual(encryptedBackup(), localRaw)

  // Reset clears storage
  await resetVault()
  assert.equal(hasVault(), false)
})

test('throws typed storage-failure when localStorage write fails', async () => {
  failWrites = true
  await assert.rejects(
    () => unlockVault('passphrase-di-prova-123'),
    (err: unknown) => err instanceof VaultError && err.code === 'storage-failure',
  )
})
