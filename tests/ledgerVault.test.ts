import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import {
  encryptedBackup,
  hasVault,
  MAX_BACKUP_BYTES,
  resetVault,
  unlockVault,
  VaultError,
} from '../src/ledgerVault.ts'
import type { Ledger } from '../src/ledgerVault.ts'

const store = new Map<string, string>()
let failNextSetItem = false

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    setItem(key: string, value: string) {
      if (failNextSetItem) {
        failNextSetItem = false
        throw new DOMException('Quota exceeded', 'QuotaExceededError')
      }
      store.set(key, value)
    },
    removeItem(key: string) {
      store.delete(key)
    },
    clear() {
      store.clear()
    },
  },
  configurable: true,
})

await initializeStorage()

beforeEach(() => {
  store.clear()
  failNextSetItem = false
})

async function assertVaultError(promise: Promise<unknown>, expectedCode: VaultError['code']) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof VaultError, `Expected VaultError, got ${String(err)}`)
    assert.equal(err.code, expectedCode)
    return true
  })
}

test('creates v1 encrypted vault, persists ledger, and rejects wrong passphrase with typed error', async () => {
  assert.equal(hasVault(), false)
  await assertVaultError(unlockVault('short-pass'), 'PASSPHRASE_TOO_SHORT')

  const vault = await unlockVault('correct-passphrase-1234')
  assert.equal(hasVault(), true)

  const nextLedger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 100000 }],
    movements: [{ id: 'mov-1', account: 'acc-1', date: '2026-11-01', label: 'Spesa', cents: -2550, kind: 'expense' }],
    spaces: [],
  }
  await vault.save(nextLedger, vault.ledger)

  const raw = encryptedBackup()
  assert.ok(raw)
  const envelope = JSON.parse(raw) as { salt: number[]; iv: number[]; data: number[] }
  assert.equal(envelope.salt.length, 16)
  assert.equal(envelope.iv.length, 12)
  assert.ok(envelope.data.length > 0)

  await assertVaultError(unlockVault('wrong-passphrase-9999'), 'WRONG_PASSPHRASE')

  const reopened = await unlockVault('correct-passphrase-1234')
  assert.deepEqual(reopened.ledger, nextLedger)
})

test('classifies malformed backup, oversized backup, invalid schema, and storage write errors', async () => {
  await assertVaultError(unlockVault('valid-passphrase-1234', '{not-json'), 'MALFORMED_BACKUP')
  await assertVaultError(unlockVault('valid-passphrase-1234', JSON.stringify({ salt: [1, 2], iv: [1], data: [] })), 'MALFORMED_BACKUP')
  await assertVaultError(unlockVault('valid-passphrase-1234', 'x'.repeat(MAX_BACKUP_BYTES + 1)), 'BACKUP_TOO_LARGE')

  // Encrypt an invalid ledger schema using the real v1 envelope format
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const material = await crypto.subtle.importKey('raw', new TextEncoder().encode('valid-passphrase-1234'), 'PBKDF2', false, ['deriveKey'])
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify({ invalid: true })))
  const badSchemaBackup = JSON.stringify({ salt: [...salt], iv: [...iv], data: [...new Uint8Array(cipher)] })
  await assertVaultError(unlockVault('valid-passphrase-1234', badSchemaBackup), 'INVALID_SCHEMA')

  // Simulate storage quota failure
  failNextSetItem = true
  await assertVaultError(unlockVault('valid-passphrase-1234'), 'STORAGE_WRITE_ERROR')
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
  const beforeEnvelope = JSON.parse(beforeRaw) as { salt: number[]; iv: number[]; data: number[] }

  await assertVaultError(
    vault.changePassphrase('wrong-current-pass', 'rotated-passphrase-5678', 'rotated-passphrase-5678'),
    'WRONG_PASSPHRASE',
  )
  await assertVaultError(
    vault.changePassphrase('initial-passphrase-1234', 'rotated-passphrase-5678', 'different-confirm-5678'),
    'PASSPHRASE_MISMATCH',
  )
  await assertVaultError(
    vault.changePassphrase('initial-passphrase-1234', 'short', 'short'),
    'PASSPHRASE_TOO_SHORT',
  )
  assert.equal(encryptedBackup(), beforeRaw)

  await vault.changePassphrase('initial-passphrase-1234', 'rotated-passphrase-5678', 'rotated-passphrase-5678')
  const afterRaw = encryptedBackup()!
  const afterEnvelope = JSON.parse(afterRaw) as { salt: number[]; iv: number[]; data: number[] }
  assert.notDeepEqual(afterEnvelope.salt, beforeEnvelope.salt)
  assert.notDeepEqual(afterEnvelope.iv, beforeEnvelope.iv)

  // Active session can still save using the newly rotated key and revision
  const updatedLedger: Ledger = {
    ...ledgerWithData,
    movements: [{ id: 'mov-2', account: 'acc-1', date: '2026-11-02', label: 'Stipendio', cents: 200000, kind: 'income' }],
  }
  await vault.save(updatedLedger, ledgerWithData)

  await assertVaultError(unlockVault('initial-passphrase-1234'), 'WRONG_PASSPHRASE')
  const reopened = await unlockVault('rotated-passphrase-5678')
  assert.deepEqual(reopened.ledger, updatedLedger)
})

test('blocks backup restore over existing vault unless overwrite is confirmed, and supports local reset', async () => {
  const first = await unlockVault('backup-passphrase-1111')
  const backupLedger: Ledger = {
    accounts: [{ id: 'acc-b', name: 'Conto Backup', provider: 'ING', opening: 75000 }],
    movements: [],
    spaces: [],
  }
  await first.save(backupLedger, first.ledger)
  const savedBackup = encryptedBackup()!

  // Reset local vault
  await resetVault()
  assert.equal(hasVault(), false)

  // Create a different local vault
  const second = await unlockVault('other-passphrase-2222')
  assert.equal(hasVault(), true)
  assert.equal(second.ledger.accounts.length, 0)

  // Restoring without overwrite flag is rejected
  await assertVaultError(unlockVault('backup-passphrase-1111', savedBackup), 'VAULT_EXISTS')

  // Restoring with overwrite: true replaces the local vault
  const restored = await unlockVault('backup-passphrase-1111', savedBackup, { overwrite: true })
  assert.deepEqual(restored.ledger, backupLedger)

  // Concurrent modification detection during save and passphrase rotation
  const concurrentA = await unlockVault('backup-passphrase-1111')
  const concurrentB = await unlockVault('backup-passphrase-1111')
  await concurrentA.save({ ...backupLedger, spaces: [{ id: 'sp-1', name: 'Casa', member: 'Alex', expenses: [] }] }, concurrentA.ledger)
  await assertVaultError(
    concurrentB.save({ ...backupLedger, spaces: [] }, concurrentB.ledger),
    'CONCURRENT_MODIFICATION',
  )
  await assertVaultError(
    concurrentB.changePassphrase('backup-passphrase-1111', 'new-passphrase-9999', 'new-passphrase-9999'),
    'CONCURRENT_MODIFICATION',
  )
})
