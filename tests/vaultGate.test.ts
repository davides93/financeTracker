import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import {
  confirmResetWorkflow,
  createInitialVaultGateState,
  submitAccessWorkflow,
  submitRestoreWorkflow,
  vaultGateReducer,
} from '../src/vaultGateState.ts'
import type {
  BackupFileLike,
  VaultGateAction,
  VaultGateRunContext,
  VaultGateState,
} from '../src/vaultGateState.ts'

type FakeVault = { id: string }

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeBackupFile(
  content: string,
  name = 'archivio-2026-12.json',
  size = content.length,
): BackupFileLike {
  return {
    name,
    size,
    async text() {
      return content
    },
  }
}

describe('VaultGate modes, forms, guards, and busy feedback', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { VaultGateView } = await vite.ssrLoadModule('/src/VaultGate.tsx')

  function renderView(state: VaultGateState): string {
    return renderToStaticMarkup(
      React.createElement(VaultGateView, {
        state,
        nativeStorage: false,
        onSwitchMode: () => {},
        onPassphraseChange: () => {},
        onConfirmPassphraseChange: () => {},
        onToggleShowPassphrase: () => {},
        onToggleShowConfirmPassphrase: () => {},
        onAccessSubmit: () => {},
        onBackupFileChange: () => {},
        onClearBackupFile: () => {},
        onBackupPassphraseChange: () => {},
        onToggleShowBackupPassphrase: () => {},
        onConfirmReplaceChange: () => {},
        onRestoreSubmit: () => {},
        onRequestReset: () => {},
        onCancelReset: () => {},
        onConfirmReset: () => {},
      }),
    )
  }

  function createHarness(vaultExists: boolean) {
    let state = createInitialVaultGateState(vaultExists)
    let locked = false
    const unlockCalls: Array<{
      password: string
      backup?: string
      options?: { replace?: boolean }
    }> = []
    let resetCalls = 0
    const unlockedVaults: FakeVault[] = []

    let unlockImpl: VaultGateRunContext<FakeVault>['unlockVault'] = async (
      password,
      backup,
      options,
    ) => {
      unlockCalls.push({ password, backup, options })
      return { id: backup ? 'restored' : 'local' }
    }
    let resetImpl: VaultGateRunContext<FakeVault>['resetVault'] = async () => {
      resetCalls += 1
    }

    const dispatch = (action: VaultGateAction) => {
      state = vaultGateReducer(state, action)
    }

    const ctx: VaultGateRunContext<FakeVault> = {
      getState: () => state,
      dispatch,
      isLocked: () => locked,
      setLocked: (value) => {
        locked = value
      },
      unlockVault: (password, backup, options) => unlockImpl(password, backup, options),
      resetVault: () => resetImpl(),
      onUnlock: (vault) => unlockedVaults.push(vault),
    }

    return {
      get state() {
        return state
      },
      dispatch,
      ctx,
      unlockCalls,
      get resetCalls() {
        return resetCalls
      },
      unlockedVaults,
      setUnlockImpl(fn: VaultGateRunContext<FakeVault>['unlockVault']) {
        unlockImpl = fn
      },
      setResetImpl(fn: VaultGateRunContext<FakeVault>['resetVault']) {
        resetImpl = fn
      },
      render() {
        return renderView(state)
      },
    }
  }

  test('mounts only the active mode form and displays mode-appropriate tabs', () => {
    const existing = createHarness(true)
    const accessHtml = existing.render()
    assert.ok(accessHtml.includes('role="tablist"'))
    assert.ok(accessHtml.includes('Sblocca archivio'))
    assert.ok(accessHtml.includes('Ripristina da copia'))
    assert.ok(accessHtml.includes('id="vault-passphrase"'))
    assert.equal(accessHtml.includes('id="vault-backup-passphrase"'), false)
    assert.equal(accessHtml.includes('id="vault-backup-file"'), false)
    assert.equal(accessHtml.includes('Azzera archivio locale'), false)

    existing.dispatch({ type: 'switchMode', mode: 'restore' })
    const restoreHtml = existing.render()
    assert.ok(restoreHtml.includes('id="vault-backup-file"'))
    assert.ok(restoreHtml.includes('id="vault-backup-passphrase"'))
    assert.ok(restoreHtml.includes('Passphrase della copia cifrata'))
    assert.ok(restoreHtml.includes('Sostituisci da copia cifrata'))
    assert.ok(restoreHtml.includes('Azzera archivio locale'))
    assert.equal(restoreHtml.includes('id="vault-passphrase"'), false)
    assert.equal(restoreHtml.includes('id="vault-confirm-passphrase"'), false)

    const fresh = createHarness(false)
    const createHtml = fresh.render()
    assert.ok(createHtml.includes('Crea archivio'))
    assert.ok(createHtml.includes('id="vault-confirm-passphrase"'))
    fresh.dispatch({ type: 'switchMode', mode: 'restore' })
    const freshRestoreHtml = fresh.render()
    assert.ok(freshRestoreHtml.includes('Ripristina da copia cifrata'))
    assert.equal(freshRestoreHtml.includes('Confermo di voler sostituire'), false)
    assert.equal(freshRestoreHtml.includes('Azzera archivio locale'), false)
  })

  test('leaving the restore tab forgets the chosen copy and its passphrase', () => {
    const harness = createHarness(true)
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    harness.dispatch({ type: 'setBackupFile', file: makeBackupFile('{"v":2}') })
    harness.dispatch({ type: 'setBackupPassphrase', value: 'passphrase-backup-valida' })
    harness.dispatch({ type: 'switchMode', mode: 'access' })
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    assert.equal(harness.state.backupFile, null)
    assert.equal(harness.state.backupPassphrase, '')
  })

  test('unlocking an archive that another tab has reset does not create an empty one', async () => {
    const harness = createHarness(true)
    let stored = false
    harness.ctx.hasVault = () => stored
    harness.dispatch({ type: 'setPassphrase', value: 'passphrase-locale-valida' })
    await submitAccessWorkflow(harness.ctx)
    assert.equal(harness.unlockCalls.length, 0)
    assert.equal(harness.state.vaultExists, false)
    assert.equal(harness.state.passphrase, '')
    assert.match(harness.state.error, /non è più su questo dispositivo/)
    assert.ok(harness.render().includes('Crea archivio'))

    const present = createHarness(true)
    stored = true
    present.ctx.hasVault = () => stored
    present.dispatch({ type: 'setPassphrase', value: 'passphrase-locale-valida' })
    await submitAccessWorkflow(present.ctx)
    assert.equal(present.unlockCalls.length, 1)
  })

  test('restore mode form submission calls unlockVault with backup text and never creates an empty vault when !vaultExists', async () => {
    const harness = createHarness(false)
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    harness.dispatch({ type: 'setBackupFile', file: makeBackupFile('{"v":2,"backup":true}') })
    harness.dispatch({ type: 'setBackupPassphrase', value: 'passphrase-backup-valida' })

    // Button is enabled even though confirmPassphrase is empty and no checkbox is needed when !vaultExists.
    const htmlBefore = harness.render()
    assert.ok(
      htmlBefore.includes(
        '<button class="connect vault-submit vault-submit-full" type="submit">Ripristina da copia cifrata</button>',
      ),
    )

    await submitRestoreWorkflow(harness.ctx)

    assert.equal(harness.state.error, '')
    assert.equal(harness.unlockCalls.length, 1)
    assert.deepEqual(harness.unlockCalls[0], {
      password: 'passphrase-backup-valida',
      backup: '{"v":2,"backup":true}',
      options: { replace: false },
    })
    assert.deepEqual(harness.unlockedVaults, [{ id: 'restored' }])
  })

  test('confirmReplace scopes strictly to restore replacement and resets on failed decryption or tab switch', async () => {
    const harness = createHarness(true)
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    harness.dispatch({ type: 'setBackupFile', file: makeBackupFile('{"v":2,"bad":true}') })
    harness.dispatch({ type: 'setBackupPassphrase', value: 'passphrase-errata-1234' })

    // Before checking confirmReplace, restore submit is disabled while Azzera archivio locale only opens step 2.
    const htmlUnchecked = harness.render()
    assert.ok(
      htmlUnchecked.includes(
        '<button class="connect vault-submit vault-submit-full" type="submit" disabled="">Sostituisci da copia cifrata</button>',
      ),
    )

    // Checking confirmReplace enables Sostituisci da copia cifrata and does not trigger resetVault.
    harness.dispatch({ type: 'setConfirmReplace', checked: true })
    const htmlChecked = harness.render()
    assert.ok(
      htmlChecked.includes(
        '<button class="connect vault-submit vault-submit-full" type="submit">Sostituisci da copia cifrata</button>',
      ),
    )
    assert.equal(harness.resetCalls, 0)
    assert.equal(harness.state.confirmResetOpen, false)

    // Failed decryption resets confirmReplace to false and shows the error banner.
    harness.setUnlockImpl(async () => {
      throw new Error('Passphrase errata per questa copia cifrata.')
    })
    await submitRestoreWorkflow(harness.ctx)
    assert.equal(harness.state.confirmReplace, false)
    assert.equal(harness.state.error, 'Passphrase errata per questa copia cifrata.')

    // Checking confirmReplace again and switching tabs resets it to false.
    harness.dispatch({ type: 'setConfirmReplace', checked: true })
    assert.equal(harness.state.confirmReplace, true)
    harness.dispatch({ type: 'switchMode', mode: 'access' })
    assert.equal(harness.state.confirmReplace, false)
    assert.equal(harness.state.error, '')
  })

  test('Azzera archivio locale requires explicit two-step inline confirmation and dismisses on Annulla or tab switch', async () => {
    const harness = createHarness(true)
    harness.dispatch({ type: 'switchMode', mode: 'restore' })

    // Confirming reset before step 1 does nothing.
    await confirmResetWorkflow(harness.ctx)
    assert.equal(harness.resetCalls, 0)

    // Step 1 reveals inline confirmation buttons without wiping data.
    harness.dispatch({ type: 'requestReset' })
    assert.equal(harness.state.confirmResetOpen, true)
    assert.equal(harness.resetCalls, 0)
    const confirmHtml = harness.render()
    assert.ok(confirmHtml.includes('Conferma azzeramento definitivo'))
    assert.ok(confirmHtml.includes('Annulla'))

    // Clicking Annulla dismisses confirmation without data loss.
    harness.dispatch({ type: 'cancelReset' })
    assert.equal(harness.state.confirmResetOpen, false)
    assert.equal(harness.resetCalls, 0)

    // Re-opening and switching tabs also dismisses confirmation without data loss.
    harness.dispatch({ type: 'requestReset' })
    assert.equal(harness.state.confirmResetOpen, true)
    harness.dispatch({ type: 'switchMode', mode: 'access' })
    assert.equal(harness.state.confirmResetOpen, false)
    assert.equal(harness.resetCalls, 0)

    // Completing step 2 calls resetVault, shows busy label while running, and returns to create mode with notice.
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    harness.dispatch({ type: 'requestReset' })
    const pendingReset = deferred<void>()
    harness.setResetImpl(() => pendingReset.promise)

    const resetPromise = confirmResetWorkflow(harness.ctx)
    const busyResetHtml = harness.render()
    assert.ok(busyResetHtml.includes('Azzeramento in corso…'))
    assert.ok(busyResetHtml.includes('disabled=""'))

    pendingReset.resolve()
    await resetPromise

    assert.equal(harness.state.vaultExists, false)
    assert.equal(harness.state.mode, 'access')
    assert.equal(harness.state.confirmResetOpen, false)
    assert.ok(harness.state.notice.includes('Archivio locale azzerato'))
  })

  function assertInputDisabled(html: string, id: string) {
    const match = html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))
    assert.ok(match, `Expected input #${id} to be rendered`)
    assert.ok(
      match[0].includes('disabled=""'),
      `Expected input #${id} to be disabled, got: ${match[0]}`,
    )
  }

  test('displays operation-specific Italian busy labels while inputs remain disabled', async () => {
    // 1. Unlock
    const unlockHarness = createHarness(true)
    const pendingUnlock = deferred<FakeVault>()
    unlockHarness.setUnlockImpl(() => pendingUnlock.promise)
    unlockHarness.dispatch({ type: 'setPassphrase', value: 'passphrase-locale-valida' })
    const unlockRun = submitAccessWorkflow(unlockHarness.ctx)
    const unlockBusyHtml = unlockHarness.render()
    assert.ok(unlockBusyHtml.includes('Sblocco in corso…'))
    assertInputDisabled(unlockBusyHtml, 'vault-passphrase')
    pendingUnlock.resolve({ id: 'unlocked' })
    await unlockRun

    // 2. Create
    const createHarnessInst = createHarness(false)
    const pendingCreate = deferred<FakeVault>()
    createHarnessInst.setUnlockImpl(() => pendingCreate.promise)
    createHarnessInst.dispatch({ type: 'setPassphrase', value: 'nuova-passphrase-valida' })
    createHarnessInst.dispatch({ type: 'setConfirmPassphrase', value: 'nuova-passphrase-valida' })
    const createRun = submitAccessWorkflow(createHarnessInst.ctx)
    const createBusyHtml = createHarnessInst.render()
    assert.ok(createBusyHtml.includes('Creazione archivio…'))
    assertInputDisabled(createBusyHtml, 'vault-passphrase')
    assertInputDisabled(createBusyHtml, 'vault-confirm-passphrase')
    pendingCreate.resolve({ id: 'created' })
    await createRun

    // 3. Restore
    const restoreHarness = createHarness(true)
    const pendingRestore = deferred<FakeVault>()
    restoreHarness.setUnlockImpl(() => pendingRestore.promise)
    restoreHarness.dispatch({ type: 'switchMode', mode: 'restore' })
    restoreHarness.dispatch({ type: 'setBackupFile', file: makeBackupFile('{"v":2}') })
    restoreHarness.dispatch({ type: 'setBackupPassphrase', value: 'passphrase-backup-valida' })
    restoreHarness.dispatch({ type: 'setConfirmReplace', checked: true })
    const restoreRun = submitRestoreWorkflow(restoreHarness.ctx)
    const restoreBusyHtml = restoreHarness.render()
    assert.ok(restoreBusyHtml.includes('Decifratura in corso…'))
    assertInputDisabled(restoreBusyHtml, 'vault-backup-file')
    assertInputDisabled(restoreBusyHtml, 'vault-backup-passphrase')
    pendingRestore.resolve({ id: 'restored' })
    await restoreRun
  })

  test('clears stale errors immediately on passphrase edits, file changes, and mode switches', async () => {
    const harness = createHarness(false)

    // Both invalid fields are reported together and listed in the summary.
    harness.dispatch({ type: 'setPassphrase', value: 'corta' })
    await submitAccessWorkflow(harness.ctx)
    assert.deepEqual(Object.keys(harness.state.fieldErrors), ['passphrase', 'confirmPassphrase'])
    assert.ok(harness.render().includes('Controlla 2 campi prima di continuare'))
    assert.ok(harness.render().includes('href="#vault-passphrase"'))
    harness.dispatch({ type: 'setPassphrase', value: 'corta-editata' })
    assert.deepEqual(harness.state.fieldErrors, {})
    assert.equal(harness.render().includes('form-error-summary'), false)

    // Mismatch error -> cleared when editing #vault-confirm-passphrase
    harness.dispatch({ type: 'setPassphrase', value: 'passphrase-valida-123' })
    harness.dispatch({ type: 'setConfirmPassphrase', value: 'diversa-123456' })
    await submitAccessWorkflow(harness.ctx)
    assert.ok(harness.state.fieldErrors.confirmPassphrase?.includes('non coincidono'))
    harness.dispatch({ type: 'setConfirmPassphrase', value: 'passphrase-valida-123' })
    assert.deepEqual(harness.state.fieldErrors, {})

    // Restore mode: each edit clears its own field and leaves the other error visible.
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    harness.dispatch({ type: 'setBackupPassphrase', value: 'breve' })
    await submitRestoreWorkflow(harness.ctx)
    assert.deepEqual(Object.keys(harness.state.fieldErrors), ['backupFile', 'backupPassphrase'])
    harness.dispatch({ type: 'setBackupFile', file: makeBackupFile('{"v":2}') })
    assert.deepEqual(Object.keys(harness.state.fieldErrors), ['backupPassphrase'])
    harness.dispatch({ type: 'setBackupPassphrase', value: 'breve-modificata' })
    assert.deepEqual(harness.state.fieldErrors, {})

    // Operational alert -> cleared on passphrase edit, new backup file, and mode switch
    harness.setUnlockImpl(async () => {
      throw new Error('Passphrase errata per questa copia cifrata.')
    })
    const edits: VaultGateAction[] = [
      { type: 'setBackupPassphrase', value: 'altra-passphrase-valida' },
      { type: 'setBackupFile', file: makeBackupFile('{"v":2,"other":true}', 'altro.json') },
      { type: 'switchMode', mode: 'access' },
    ]
    for (const edit of edits) {
      await submitRestoreWorkflow(harness.ctx)
      assert.ok(harness.render().includes('class="vault-alert"'))
      harness.dispatch(edit)
      assert.equal(harness.state.error, '')
      assert.equal(harness.render().includes('class="vault-alert"'), false)
    }

    // Field errors -> cleared on switching modes
    harness.dispatch({ type: 'setPassphrase', value: 'corta' })
    await submitAccessWorkflow(harness.ctx)
    assert.ok(harness.state.fieldErrors.passphrase)
    harness.dispatch({ type: 'switchMode', mode: 'restore' })
    assert.deepEqual(harness.state.fieldErrors, {})
  })
})

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got ${hex}`)
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const [lighter, darker] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (lighter + 0.05) / (darker + 0.05)
}

test('VaultGate associates passphrase input with visible 12-character hint via FormField aria-describedby in all states', () => {
  const source = readFileSync(new URL('../src/VaultGate.tsx', import.meta.url), 'utf8')
  const formFieldSource = readFileSync(new URL('../src/FormField.tsx', import.meta.url), 'utf8')

  const passphraseFieldMatch = source.match(
    /<FormField[\s\S]*?label="Passphrase"[\s\S]*?<\/FormField>/,
  )
  assert.ok(passphraseFieldMatch, 'Expected Passphrase FormField block')
  const passphraseField = passphraseFieldMatch[0]

  assert.match(
    passphraseField,
    /hint="Almeno 12 caratteri\."/,
    'Passphrase length hint must render unconditionally in both new-vault and existing-vault states',
  )
  assert.doesNotMatch(
    passphraseField,
    /hint=\{!vaultExists/,
    'Passphrase length hint must not be gated by !vaultExists',
  )

  const inputMatch = passphraseField.match(/<input[\s\S]*?\/>/)
  assert.ok(inputMatch, 'Expected passphrase <input> inside FormField')
  const inputTag = inputMatch[0]
  assert.match(inputTag, /\{\.\.\.props\}/)
  assert.match(inputTag, /name="password"/)
  assert.match(inputTag, /minLength=\{12\}/)
  assert.match(inputTag, /\brequired\b/)

  assert.match(formFieldSource, /<label htmlFor=\{controlId\}[^>]*>\s*\{label\}\s*<\/label>/)
  assert.match(formFieldSource, /'aria-describedby': describedBy/)
  assert.match(formFieldSource, /<p id=\{hintId\} className="form-field-hint">\s*\{hint\}\s*<\/p>/)
})

test('VaultGate passphrase hint color meets WCAG 2.2 SC 1.4.3 (>= 4.5:1) on card and page backgrounds', () => {
  const css = readFileSync(new URL('../src/FormField.css', import.meta.url), 'utf8')
  const hintRule = css.match(/\.form-field-hint\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6})/)
  assert.ok(hintRule, 'Expected .form-field-hint rule with 6-digit hex color')

  const hintColor = hintRule[1]
  const onCardWhite = contrastRatio(hintColor, '#ffffff')
  const onPaper = contrastRatio(hintColor, '#fcfbf7')

  assert.ok(
    onCardWhite >= 4.5,
    `Expected contrast on #ffffff >= 4.5:1, got ${onCardWhite.toFixed(2)}:1`,
  )
  assert.ok(onPaper >= 4.5, `Expected contrast on #fcfbf7 >= 4.5:1, got ${onPaper.toFixed(2)}:1`)
})
