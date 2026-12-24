import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'

type VaultSnapshot = { envelope: string; revision: number }
type InvokeRecord = { cmd: string; args: Record<string, unknown> }

let dbRow: VaultSnapshot | null = null
// Like the triggers in vault.rs: every change counts, and a reset does not start over.
let dbRevision = 0
let invocations: InvokeRecord[] = []

async function mockInvoke(cmd: string, args: Record<string, unknown> = {}) {
  invocations.push({ cmd, args })
  if (cmd === 'vault_read') {
    return dbRow ? { ...dbRow } : null
  }
  if (cmd === 'vault_write') {
    const expectedRevision = (args.expectedRevision ?? null) as number | null
    const value = args.value as string
    const currentRevision = dbRow?.revision ?? null
    if (currentRevision !== expectedRevision) {
      throw new Error('Archivio modificato. Chiudi e riapri l’app.')
    }
    dbRevision += 1
    dbRow = { envelope: value, revision: dbRevision }
    return dbRevision
  }
  if (cmd === 'vault_clear') {
    const expectedRevision = (args.expectedRevision ?? null) as number | null
    const currentRevision = dbRow?.revision ?? null
    if (currentRevision !== expectedRevision) {
      throw new Error('Archivio modificato. Chiudi e riapri l’app.')
    }
    dbRow = null
    dbRevision += 1
    return undefined
  }
  throw new Error(`Unexpected Tauri command: ${cmd}`)
}

;(globalThis as Record<string, unknown>).isTauri = true
;(globalThis as Record<string, unknown>).window = {
  __TAURI_INTERNALS__: {
    invoke: mockInvoke,
  },
}

const { clearStorage, initializeStorage, nativeStorage, readRevision, readStorage, writeStorage } =
  await import('../src/vaultStorage.ts')
const { emptyLedger, encryptedBackup, hasVault, resetVault, unlockVault, VaultError } =
  await import('../src/ledgerVault.ts')

const PASSPHRASE = 'passphrase-tauri-test-123'

beforeEach(async () => {
  dbRow = null
  dbRevision = 0
  invocations = []
  await initializeStorage()
})

test('mocked Tauri mode sends integer expectedRevision instead of full previous envelope on save and clear', async () => {
  assert.equal(nativeStorage, true)
  assert.equal(hasVault(), false)
  assert.equal(readRevision(), null)

  invocations = []
  const created = await unlockVault(PASSPHRASE)
  assert.equal(hasVault(), true)
  assert.equal(readRevision(), 1)
  assert.equal(invocations.length, 1)
  assert.equal(invocations[0].cmd, 'vault_write')
  assert.equal(invocations[0].args.expectedRevision, null)
  assert.equal('expected' in invocations[0].args, false)
  assert.equal(typeof invocations[0].args.value, 'string')

  invocations = []
  const nextLedger = {
    ...emptyLedger,
    accounts: [{ id: 'a1', name: 'Conto Desktop', provider: 'ING', opening: 100_000 }],
  }
  await created.save(nextLedger)
  assert.equal(readRevision(), 2)
  assert.equal(invocations.length, 1)
  assert.equal(invocations[0].cmd, 'vault_write')
  assert.equal(invocations[0].args.expectedRevision, 1)
  assert.equal('expected' in invocations[0].args, false)
  const serializedArgs = JSON.stringify(invocations[0].args)
  const valueLen = (invocations[0].args.value as string).length
  // Payload overhead beyond the new envelope string itself should stay tiny (<100 bytes).
  assert.ok(serializedArgs.length - JSON.stringify(invocations[0].args.value).length < 100)
  assert.ok(valueLen > 0)
  assert.equal(encryptedBackup(), dbRow?.envelope)

  // Re-initialize from native snapshot and verify revision is restored.
  await initializeStorage()
  assert.equal(readRevision(), 2)
  assert.equal(readStorage(), dbRow?.envelope)

  const reopened = await unlockVault(PASSPHRASE)
  assert.deepEqual(reopened.ledger, nextLedger)

  // Simulate another desktop instance updating the SQLite row to revision 3.
  const externalEnvelope = '{"v":2,"external":true}'
  dbRevision = 3
  dbRow = { envelope: externalEnvelope, revision: dbRevision }
  await assert.rejects(
    () => reopened.save(emptyLedger),
    (err: unknown) =>
      err instanceof VaultError &&
      err.code === 'concurrent-modification' &&
      err.message === 'Archivio modificato in un’altra sessione. Chiudi e riapri l’app.',
  )
  assert.equal(dbRow.envelope, externalEnvelope)
  assert.equal(dbRow.revision, 3)

  // Direct writeStorage rejects stale revision without mutating cached native state.
  await assert.rejects(
    () => writeStorage(2, '{"v":2,"stale":true}'),
    /Archivio modificato in un’altra sessione\. Chiudi e riapri l’app\./,
  )
  assert.equal(readRevision(), 2)

  // Resync and clear via resetVault / clearStorage.
  await initializeStorage()
  assert.equal(readRevision(), 3)
  invocations = []
  await resetVault()
  assert.equal(invocations.length, 1)
  assert.equal(invocations[0].cmd, 'vault_clear')
  assert.equal(invocations[0].args.expectedRevision, 3)
  assert.equal(hasVault(), false)
  assert.equal(readRevision(), null)

  // Clearing an already-empty vault with expectedRevision=null succeeds cleanly.
  await clearStorage(null)
  assert.equal(readRevision(), null)
})

test('a stale desktop session cannot overwrite an archive created after a reset', async () => {
  const stale = await unlockVault(PASSPHRASE)
  await resetVault()
  const fresh = await unlockVault('passphrase-nuova-dopo-reset')
  await fresh.save({
    ...emptyLedger,
    accounts: [{ id: 'new', name: 'Nuovo', provider: 'ING', opening: 1 }],
  })
  const current = dbRow?.envelope

  await assert.rejects(
    () => stale.save(emptyLedger),
    (err: unknown) => err instanceof VaultError && err.code === 'concurrent-modification',
  )
  assert.equal(dbRow?.envelope, current)
})

test('the desktop passphrase change checks and advances the revision', async () => {
  const vault = await unlockVault(PASSPHRASE)
  invocations = []
  await vault.changePassphrase(PASSPHRASE, 'passphrase-tauri-nuova-456')
  assert.deepEqual(
    invocations.map((call) => [call.cmd, call.args.expectedRevision]),
    [['vault_write', 1]],
  )
  await vault.save({
    ...emptyLedger,
    accounts: [{ id: 'a1', name: 'Conto', provider: 'ING', opening: 1 }],
  })
  assert.equal(readRevision(), 3)
  const reopened = await unlockVault('passphrase-tauri-nuova-456')
  assert.equal(reopened.ledger.accounts.length, 1)
})
