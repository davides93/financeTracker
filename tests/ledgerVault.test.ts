import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import {
  emptyLedger,
  encryptedBackup,
  hasVault,
  MAX_BACKUP_BYTES,
  resetVault,
  unlockVault,
  VaultError,
} from '../src/ledgerVault.ts'
import type { Ledger } from '../src/ledgerVault.ts'

const STORAGE_KEY = 'orizzonte.private-ledger.v1' // Public localStorage identifier, not a credential. gitleaks:allow
const PASSPHRASE = 'passphrase-di-test-molto-lunga'
const encoder = new TextEncoder()

const store = new Map<string, string>()
let storageReads: string[] = []
let failWrites = false
let onStorageRead: (() => void) | null = null

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem(key: string) {
      storageReads.push(key)
      const value = store.has(key) ? store.get(key)! : null
      if (onStorageRead) {
        const hook = onStorageRead
        onStorageRead = null
        hook()
      }
      return value
    },
    setItem(key: string, value: string) {
      if (failWrites) throw new DOMException('QuotaExceededError', 'QuotaExceededError')
      store.set(key, String(value))
    },
    removeItem(key: string) {
      if (failWrites) throw new DOMException('SecurityError', 'SecurityError')
      store.delete(key)
    },
    clear() {
      store.clear()
    },
    key(index: number) {
      return [...store.keys()][index] ?? null
    },
    get length() {
      return store.size
    },
  },
  configurable: true,
})

await initializeStorage()

beforeEach(async () => {
  failWrites = false
  onStorageRead = null
  store.clear()
  storageReads = []
  await initializeStorage()
})

async function assertVaultError(promise: Promise<unknown>, expectedCode: VaultError['code']) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof VaultError, `Expected VaultError, got ${String(err)}`)
    assert.equal(err.code, expectedCode)
    return true
  })
}

async function createLegacyV1Envelope(password: string, payload: unknown): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(JSON.stringify(payload)))
  return JSON.stringify({ salt: [...salt], iv: [...iv], data: [...new Uint8Array(data)] })
}

test('creates, saves, and unlocks a vault with the right passphrase, and throws wrong-passphrase on mismatch', async () => {
  assert.equal(hasVault(), false)
  await assertVaultError(unlockVault('short-pass'), 'passphrase-too-short')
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

test('throws typed invalid-json, backup-too-large, and invalid-schema errors without overwriting existing vault', async () => {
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

  await assertVaultError(
    unlockVault('passphrase-originale-123', 'x'.repeat(MAX_BACKUP_BYTES + 1), { replace: true }),
    'backup-too-large',
  )
  assert.equal(encryptedBackup(), originalRaw)

  const badSchemaBackup = await createLegacyV1Envelope('passphrase-backup-1234', { accounts: 'not-an-array' })
  await assert.rejects(
    () => unlockVault('passphrase-backup-1234', badSchemaBackup, { replace: true }),
    (err: unknown) => err instanceof VaultError && err.code === 'invalid-schema',
  )
  assert.equal(encryptedBackup(), originalRaw)
})

test('rotates passphrase with fresh salt and IV, rejects wrong current passphrase, and keeps session writable', async () => {
  const vault = await unlockVault('initial-passphrase-1234')
  const ledgerWithData: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Carta', provider: 'Revolut', opening: 50000 }],
    movements: [],
    spaces: [],
  }
  await vault.save(ledgerWithData, vault.ledger)
  const beforeRaw = encryptedBackup()!
  const beforeEnvelope = JSON.parse(beforeRaw) as { v: number; salt: string; iv: string; data: string }

  await assertVaultError(
    vault.changePassphrase('wrong-current-pass', 'rotated-passphrase-5678', 'rotated-passphrase-5678'),
    'wrong-passphrase',
  )
  await assertVaultError(
    vault.changePassphrase('initial-passphrase-1234', 'rotated-passphrase-5678', 'different-confirm-5678'),
    'passphrase-mismatch',
  )
  await assertVaultError(
    vault.changePassphrase('initial-passphrase-1234', 'short', 'short'),
    'passphrase-too-short',
  )
  assert.equal(encryptedBackup(), beforeRaw)

  await vault.changePassphrase('initial-passphrase-1234', 'rotated-passphrase-5678', 'rotated-passphrase-5678')
  const afterRaw = encryptedBackup()!
  const afterEnvelope = JSON.parse(afterRaw) as { v: number; salt: string; iv: string; data: string }
  assert.equal(afterEnvelope.v, 2)
  assert.notEqual(afterEnvelope.salt, beforeEnvelope.salt)
  assert.notEqual(afterEnvelope.iv, beforeEnvelope.iv)

  // Active session can still save using the newly rotated key and revision
  const updatedLedger: Ledger = {
    ...ledgerWithData,
    movements: [{ id: 'mov-2', account: 'acc-1', date: '2026-11-02', label: 'Stipendio', cents: 200000, kind: 'income' }],
  }
  await vault.save(updatedLedger, ledgerWithData)

  await assertVaultError(unlockVault('initial-passphrase-1234'), 'wrong-passphrase')
  const reopened = await unlockVault('rotated-passphrase-5678')
  assert.deepEqual(reopened.ledger, updatedLedger)

  // Concurrent modification detection during passphrase rotation
  const concurrentA = await unlockVault('rotated-passphrase-5678')
  const concurrentB = await unlockVault('rotated-passphrase-5678')
  await concurrentA.save({ ...updatedLedger, spaces: [{ id: 'sp-1', name: 'Casa', member: 'Alex', expenses: [] }] }, concurrentA.ledger)
  await assertVaultError(
    concurrentB.changePassphrase('rotated-passphrase-5678', 'new-passphrase-9999', 'new-passphrase-9999'),
    'concurrent-modification',
  )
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

  // Also supports overwrite: true alias
  const restoredAlias = await unlockVault('passphrase-backup-valido', backupPayload, { overwrite: true })
  assert.equal(restoredAlias.ledger.accounts[0].name, 'Conto Ripristinato')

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

test('round-trips v2 base64 envelopes for empty, small, and multi-megabyte ledgers', async () => {
  assert.equal(hasVault(), false)
  const created = await unlockVault(PASSPHRASE)
  assert.deepEqual(created.ledger, emptyLedger)
  assert.equal(hasVault(), true)

  const emptyEnvelope = JSON.parse(encryptedBackup()!) as Record<string, unknown>
  assert.equal(emptyEnvelope.v, 2)
  assert.equal(typeof emptyEnvelope.salt, 'string')
  assert.equal(typeof emptyEnvelope.iv, 'string')
  assert.equal(typeof emptyEnvelope.data, 'string')

  const smallLedger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 125000 }],
    movements: [{ id: 'mov-1', account: 'acc-1', date: '2026-11-10', label: 'Spesa alimentare', cents: -4250, kind: 'expense' }],
    spaces: [{ id: 'sp-1', name: 'Casa', member: 'Alex', expenses: [{ id: 'e-1', label: 'Bolletta', cents: 9000, payer: 'me' }] }],
  }
  await created.save(smallLedger)

  const reopenedSmall = await unlockVault(PASSPHRASE)
  assert.deepEqual(reopenedSmall.ledger, smallLedger)

  // Build a >2 MiB plaintext ledger to exercise multi-chunk base64 encode/decode without stack overflow.
  const largeMovements = Array.from({ length: 15_000 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    account: 'acc-1',
    date: `2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
    label: `Movimento bancario numero ${i} descrizione estesa`,
    cents: -((i % 5000) + 100),
    kind: (i % 5 === 0 ? 'income' : 'expense') as 'income' | 'expense',
  }))
  const largeLedger: Ledger = { ...smallLedger, movements: largeMovements }
  const plaintextSize = JSON.stringify(largeLedger).length
  assert.ok(plaintextSize > 2 * 1024 * 1024, `expected >2 MiB plaintext, got ${plaintextSize}`)

  await reopenedSmall.save(largeLedger)
  const rawLarge = encryptedBackup()!
  const parsedLarge = JSON.parse(rawLarge) as { v: number; salt: string; iv: string; data: string }
  assert.equal(parsedLarge.v, 2)
  assert.ok(rawLarge.length / plaintextSize < 1.35, `expected ~1.33x ratio, got ${(rawLarge.length / plaintextSize).toFixed(2)}x`)

  const reopenedLarge = await unlockVault(PASSPHRASE)
  assert.equal(reopenedLarge.ledger.movements.length, largeMovements.length)
  assert.deepEqual(reopenedLarge.ledger.movements[0], largeMovements[0])
  assert.deepEqual(reopenedLarge.ledger.movements.at(-1), largeMovements.at(-1))
})

test('unlocks legacy v1 integer-array vault and upgrades to v2 on save with exact v1 CAS expected value', async () => {
  const initialLedger: Ledger = {
    accounts: [{ id: 'a1', name: 'Revolut', provider: 'Revolut', opening: 50000 }],
    movements: [{ id: 'm1', account: 'a1', date: '2026-10-01', label: 'Stipendio', cents: 200000, kind: 'income' }],
    spaces: [],
  }
  const legacyV1 = await createLegacyV1Envelope(PASSPHRASE, initialLedger)
  store.set(STORAGE_KEY, legacyV1)

  const vault = await unlockVault(PASSPHRASE)
  assert.deepEqual(vault.ledger, initialLedger)
  // Unlocking a legacy vault does not mutate storage until save() is called.
  assert.equal(store.get(STORAGE_KEY), legacyV1)

  const updatedLedger: Ledger = {
    ...initialLedger,
    movements: [...initialLedger.movements, { id: 'm2', account: 'a1', date: '2026-10-02', label: 'Affitto', cents: -80000, kind: 'expense' }],
  }
  storageReads = []
  await vault.save(updatedLedger)

  // Verify writeStorage performed the CAS read against the legacy v1 value.
  assert.ok(storageReads.includes(STORAGE_KEY))
  const upgradedRaw = store.get(STORAGE_KEY)!
  assert.notEqual(upgradedRaw, legacyV1)
  const upgraded = JSON.parse(upgradedRaw) as Record<string, unknown>
  assert.equal(upgraded.v, 2)
  assert.equal(typeof upgraded.salt, 'string')
  assert.equal(typeof upgraded.iv, 'string')
  assert.equal(typeof upgraded.data, 'string')

  const reopened = await unlockVault(PASSPHRASE)
  assert.deepEqual(reopened.ledger, updatedLedger)
})

test('restores legacy v1 and v2 encrypted backups onto empty profile and persists v2', async () => {
  const backupLedger: Ledger = {
    accounts: [{ id: 'a1', name: 'Conto', provider: 'ING', opening: 1000 }],
    movements: [{ id: 'm1', account: 'a1', date: '2026-09-15', label: 'Caffè', cents: -150, kind: 'expense' }],
    spaces: [],
  }
  const legacyBackup = await createLegacyV1Envelope(PASSPHRASE, backupLedger)

  const restoredFromV1 = await unlockVault(PASSPHRASE, legacyBackup)
  assert.deepEqual(restoredFromV1.ledger, backupLedger)
  const storedAfterV1Restore = store.get(STORAGE_KEY)!
  assert.equal((JSON.parse(storedAfterV1Restore) as { v: number }).v, 2)

  // Restoring when a vault already exists must fail without overwriting storage.
  await assert.rejects(() => unlockVault(PASSPHRASE, legacyBackup))
  assert.equal(store.get(STORAGE_KEY), storedAfterV1Restore)

  // Clear profile and restore from the exported v2 backup.
  store.clear()
  const restoredFromV2 = await unlockVault(PASSPHRASE, storedAfterV1Restore)
  assert.deepEqual(restoredFromV2.ledger, backupLedger)
  assert.equal((JSON.parse(store.get(STORAGE_KEY)!) as { v: number }).v, 2)
})

test('rejects corrupt base64 payloads, malformed envelopes, and unsupported versions without overwriting storage', async () => {
  const validSalt = 'AAAAAAAAAAAAAAAAAAAAAA==' // 16 zero bytes
  const validIv = 'AAAAAAAAAAAAAAAA' // 12 zero bytes
  const validData = 'AAAAAAAAAAAAAAAAAAAAAA==' // 16 zero bytes

  const invalidPayloads = [
    'not-json',
    'null',
    '[]',
    '"string"',
    '42',
    '{}',
    JSON.stringify({ v: 1, salt: validSalt, iv: validIv, data: validData }),
    JSON.stringify({ v: 3, salt: validSalt, iv: validIv, data: validData }),
    JSON.stringify({ v: 0, salt: validSalt, iv: validIv, data: validData }),
    JSON.stringify({ v: '2', salt: validSalt, iv: validIv, data: validData }),
    JSON.stringify({ v: null, salt: validSalt, iv: validIv, data: validData }),
    JSON.stringify({ v: 2, salt: '!!!invalid!!!', iv: validIv, data: validData }),
    JSON.stringify({ v: 2, salt: 'abc', iv: validIv, data: validData }),
    JSON.stringify({ v: 2, salt: validSalt, iv: 'AA=A', data: validData }),
    JSON.stringify({ v: 2, salt: validSalt, iv: validIv, data: 'AAAA\nBBBB' }),
    JSON.stringify({ v: 2, salt: validSalt, iv: validIv, data: 12345 }),
    JSON.stringify({ v: 2, salt: 'AAAA', iv: validIv, data: validData }), // wrong salt length
    JSON.stringify({ v: 2, salt: validSalt, iv: 'AAAA', data: validData }), // wrong iv length
    JSON.stringify({ v: 2, salt: validSalt, iv: validIv, data: 'AAAA' }), // ciphertext shorter than GCM tag
    JSON.stringify({ salt: [256], iv: Array(12).fill(0), data: Array(16).fill(0) }), // invalid v1 byte
    JSON.stringify({ salt: Array(16).fill(0), iv: [-1], data: Array(16).fill(0) }), // negative v1 byte
    JSON.stringify({ salt: Array(16).fill(0), iv: Array(12).fill(0), data: ['bad'] }), // non-numeric v1 byte
  ]

  for (const payload of invalidPayloads) {
    // As backup on empty profile: must reject and leave storage empty.
    store.clear()
    await assert.rejects(
      () => unlockVault(PASSPHRASE, payload),
      (err: unknown) => err instanceof VaultError && err.code === 'invalid-json',
    )
    assert.equal(store.has(STORAGE_KEY), false)

    // As stored vault: must reject and leave existing value untouched.
    store.set(STORAGE_KEY, payload)
    await assert.rejects(
      () => unlockVault(PASSPHRASE),
      (err: unknown) => err instanceof VaultError && err.code === 'invalid-json',
    )
    assert.equal(store.get(STORAGE_KEY), payload)
  }
})

test('rejects stale-writer CAS conflicts without overwriting storage, including during v1-to-v2 upgrade', async () => {
  const initialLedger: Ledger = {
    accounts: [{ id: 'a1', name: 'Conto', provider: 'ING', opening: 0 }],
    movements: [],
    spaces: [],
  }
  const legacyV1 = await createLegacyV1Envelope(PASSPHRASE, initialLedger)
  store.set(STORAGE_KEY, legacyV1)

  const vaultFromV1 = await unlockVault(PASSPHRASE)
  const concurrentWrite = '{"v":2,"concurrent":"external"}'
  store.set(STORAGE_KEY, concurrentWrite)

  await assert.rejects(
    () => vaultFromV1.save({ ...initialLedger, accounts: [] }),
    /Archivio modificato/,
  )
  assert.equal(store.get(STORAGE_KEY), concurrentWrite)

  // Also verify stale-writer conflict on a v2 vault and stale previous-ledger guard.
  store.clear()
  const vaultV2 = await unlockVault(PASSPHRASE)
  const firstNext: Ledger = { ...emptyLedger, accounts: [{ id: 'a2', name: 'A2', provider: 'ING', opening: 100 }] }
  await vaultV2.save(firstNext)
  const afterFirstSave = store.get(STORAGE_KEY)!

  // Stale `previous` ledger reference must reject without overwriting.
  await assert.rejects(
    () => vaultV2.save(emptyLedger, emptyLedger),
    /Archivio aggiornato/,
  )
  assert.equal(store.get(STORAGE_KEY), afterFirstSave)

  // External storage mutation must reject without overwriting.
  store.set(STORAGE_KEY, concurrentWrite)
  await assert.rejects(
    () => vaultV2.save(emptyLedger),
    /Archivio modificato/,
  )
  assert.equal(store.get(STORAGE_KEY), concurrentWrite)
})

test('rejects stale-writer CAS conflict on resetVault without mutating storage', async () => {
  await unlockVault(PASSPHRASE)
  const originalRaw = store.get(STORAGE_KEY)!
  const concurrentWrite = '{"v":2,"concurrent":"reset-conflict"}'

  onStorageRead = () => {
    store.set(STORAGE_KEY, concurrentWrite)
  }

  await assert.rejects(
    () => resetVault(),
    (err: unknown) => err instanceof VaultError && err.code === 'concurrent-modification' && /Archivio modificato/.test(err.message),
  )
  assert.equal(store.get(STORAGE_KEY), concurrentWrite)
  assert.notEqual(store.get(STORAGE_KEY), originalRaw)
})
