export type VaultMode = 'access' | 'restore'
export type VaultOperation = 'unlock' | 'create' | 'restore' | 'reset' | null

export type BackupFileLike = {
  name: string
  size: number
  text(): Promise<string>
}

type VaultField = 'passphrase' | 'confirmPassphrase' | 'backupFile' | 'backupPassphrase' | 'confirmReplace'
type FieldIssue = { field: VaultField; message: string }

export type VaultGateState = {
  vaultExists: boolean
  mode: VaultMode
  passphrase: string
  confirmPassphrase: string
  showPassphrase: boolean
  showConfirmPassphrase: boolean
  backupPassphrase: string
  showBackupPassphrase: boolean
  backupFile: BackupFileLike | null
  confirmReplace: boolean
  confirmResetOpen: boolean
  activeOp: VaultOperation
  error: string
  errorField?: VaultField
  notice: string
}

export type VaultGateAction =
  | { type: 'switchMode'; mode: VaultMode }
  | { type: 'setPassphrase'; value: string }
  | { type: 'setConfirmPassphrase'; value: string }
  | { type: 'toggleShowPassphrase' }
  | { type: 'toggleShowConfirmPassphrase' }
  | { type: 'setBackupPassphrase'; value: string }
  | { type: 'toggleShowBackupPassphrase' }
  | { type: 'setBackupFile'; file: BackupFileLike | null }
  | { type: 'setConfirmReplace'; checked: boolean }
  | { type: 'requestReset' }
  | { type: 'cancelReset' }
  | ({ type: 'setError' } & FieldIssue)
  | { type: 'startOperation'; op: Exclude<VaultOperation, null> }
  | { type: 'operationSucceeded'; clearVaultExists?: boolean; notice?: string }
  | { type: 'operationFailed'; op: Exclude<VaultOperation, null>; message: string }

export const MAX_BACKUP_BYTES = 10_000_000
export const MIN_PASSPHRASE_LENGTH = 12

export function createInitialVaultGateState(vaultExists: boolean, mode: VaultMode = 'access'): VaultGateState {
  return {
    vaultExists,
    mode,
    passphrase: '',
    confirmPassphrase: '',
    showPassphrase: false,
    showConfirmPassphrase: false,
    backupPassphrase: '',
    showBackupPassphrase: false,
    backupFile: null,
    confirmReplace: false,
    confirmResetOpen: false,
    activeOp: null,
    error: '',
    notice: '',
  }
}

function withClearedInputs(state: VaultGateState): VaultGateState {
  return {
    ...state,
    passphrase: '',
    confirmPassphrase: '',
    showPassphrase: false,
    showConfirmPassphrase: false,
    backupPassphrase: '',
    showBackupPassphrase: false,
    backupFile: null,
    confirmReplace: false,
  }
}

export function vaultGateReducer(state: VaultGateState, action: VaultGateAction): VaultGateState {
  switch (action.type) {
    case 'switchMode':
      if (state.activeOp !== null || state.mode === action.mode) return state
      return {
        ...state,
        mode: action.mode,
        confirmReplace: false,
        confirmResetOpen: false,
        error: '',
        notice: '',
      }
    case 'setPassphrase':
      return { ...state, passphrase: action.value, error: '', notice: '' }
    case 'setConfirmPassphrase':
      return { ...state, confirmPassphrase: action.value, error: '', notice: '' }
    case 'toggleShowPassphrase':
      return { ...state, showPassphrase: !state.showPassphrase }
    case 'toggleShowConfirmPassphrase':
      return { ...state, showConfirmPassphrase: !state.showConfirmPassphrase }
    case 'setBackupPassphrase':
      return { ...state, backupPassphrase: action.value, error: '', notice: '' }
    case 'toggleShowBackupPassphrase':
      return { ...state, showBackupPassphrase: !state.showBackupPassphrase }
    case 'setBackupFile':
      return { ...state, backupFile: action.file, error: '', notice: '' }
    case 'setConfirmReplace':
      return { ...state, confirmReplace: action.checked, error: '' }
    case 'requestReset':
      if (state.activeOp !== null || !state.vaultExists) return state
      return { ...state, confirmResetOpen: true, error: '', notice: '' }
    case 'cancelReset':
      if (state.activeOp !== null) return state
      return { ...state, confirmResetOpen: false, error: '' }
    case 'setError':
      return { ...state, error: action.message, errorField: action.field, notice: '' }
    case 'startOperation':
      return { ...state, activeOp: action.op, error: '', notice: '' }
    case 'operationSucceeded': {
      const cleared = withClearedInputs(state)
      if (action.clearVaultExists) {
        return {
          ...cleared,
          vaultExists: false,
          mode: 'access',
          confirmResetOpen: false,
          activeOp: null,
          error: '',
          notice: action.notice ?? '',
        }
      }
      return {
        ...cleared,
        confirmResetOpen: false,
        activeOp: null,
        error: '',
        notice: action.notice ?? '',
      }
    }
    case 'operationFailed':
      return {
        ...state,
        activeOp: null,
        confirmReplace: action.op === 'restore' ? false : state.confirmReplace,
        error: action.message,
        errorField: undefined,
        notice: '',
      }
  }
}

export function validateAccessSubmission(state: Pick<VaultGateState, 'vaultExists' | 'passphrase' | 'confirmPassphrase'>): FieldIssue | null {
  if (state.passphrase.length < MIN_PASSPHRASE_LENGTH) {
    return { field: 'passphrase', message: 'La passphrase deve contenere almeno 12 caratteri.' }
  }
  if (!state.vaultExists && state.passphrase !== state.confirmPassphrase) {
    return { field: 'confirmPassphrase', message: 'Le due passphrase non coincidono. Controlla entrambi i campi prima di continuare.' }
  }
  return null
}

export function validateRestoreSubmission(
  state: Pick<VaultGateState, 'vaultExists' | 'backupFile' | 'backupPassphrase' | 'confirmReplace'>,
): FieldIssue | null {
  if (!state.backupFile) {
    return { field: 'backupFile', message: 'Seleziona un file di backup .json prima di procedere.' }
  }
  if (state.vaultExists && !state.confirmReplace) {
    return { field: 'confirmReplace', message: 'Conferma prima di sostituire l’archivio locale esistente.' }
  }
  if (state.backupFile.size > MAX_BACKUP_BYTES) {
    return { field: 'backupFile', message: 'Il file di backup supera il limite di 10 MB.' }
  }
  if (state.backupPassphrase.length < MIN_PASSPHRASE_LENGTH) {
    return { field: 'backupPassphrase', message: 'Inserisci la passphrase della copia cifrata (almeno 12 caratteri).' }
  }
  return null
}

export function getAccessSubmitLabel(vaultExists: boolean, activeOp: VaultOperation): string {
  if (activeOp === 'unlock') return 'Sblocco in corso…'
  if (activeOp === 'create') return 'Creazione archivio…'
  return vaultExists ? 'Sblocca archivio' : 'Crea archivio'
}

export function getRestoreSubmitLabel(vaultExists: boolean, activeOp: VaultOperation): string {
  if (activeOp === 'restore') return 'Decifratura in corso…'
  return vaultExists ? 'Sostituisci da copia cifrata' : 'Ripristina da copia cifrata'
}

export function getResetConfirmLabel(activeOp: VaultOperation): string {
  if (activeOp === 'reset') return 'Azzeramento in corso…'
  return 'Conferma azzeramento definitivo'
}

export type VaultGateDispatch = (action: VaultGateAction) => void

export type VaultUnlockFn<TVault> = (
  password: string,
  backup?: string,
  options?: { replace?: boolean },
) => Promise<TVault>

export type VaultResetFn = () => Promise<void>

export type VaultGateRunContext<TVault> = {
  getState: () => VaultGateState
  dispatch: VaultGateDispatch
  isLocked: () => boolean
  setLocked: (value: boolean) => void
  unlockVault: VaultUnlockFn<TVault>
  resetVault: VaultResetFn
  onUnlock: (vault: TVault) => void
  onInputsCleared?: () => void
}

async function runExclusive<TVault>(
  ctx: VaultGateRunContext<TVault>,
  op: Exclude<VaultOperation, null>,
  work: () => Promise<void>,
) {
  if (ctx.isLocked()) return
  ctx.setLocked(true)
  ctx.dispatch({ type: 'startOperation', op })
  try {
    await work()
  } catch (err) {
    ctx.dispatch({
      type: 'operationFailed',
      op,
      message: err instanceof Error ? err.message : 'Operazione non riuscita.',
    })
  } finally {
    ctx.setLocked(false)
  }
}

export async function submitAccessWorkflow<TVault>(ctx: VaultGateRunContext<TVault>) {
  const state = ctx.getState()
  const validationError = validateAccessSubmission(state)
  if (validationError) {
    ctx.dispatch({ type: 'setError', ...validationError })
    return
  }
  const op = state.vaultExists ? 'unlock' : 'create'
  const { passphrase } = state
  await runExclusive(ctx, op, async () => {
    const unlocked = await ctx.unlockVault(passphrase)
    ctx.dispatch({ type: 'operationSucceeded' })
    ctx.onInputsCleared?.()
    ctx.onUnlock(unlocked)
  })
}

export async function submitRestoreWorkflow<TVault>(ctx: VaultGateRunContext<TVault>) {
  const state = ctx.getState()
  const validationError = validateRestoreSubmission(state)
  if (validationError) {
    ctx.dispatch({ type: 'setError', ...validationError })
    return
  }
  const { backupFile, backupPassphrase, vaultExists } = state
  if (!backupFile) return
  await runExclusive(ctx, 'restore', async () => {
    const backupText = await backupFile.text()
    const unlocked = await ctx.unlockVault(backupPassphrase, backupText, { replace: vaultExists })
    ctx.dispatch({ type: 'operationSucceeded' })
    ctx.onInputsCleared?.()
    ctx.onUnlock(unlocked)
  })
}

export async function confirmResetWorkflow<TVault>(ctx: VaultGateRunContext<TVault>) {
  const state = ctx.getState()
  if (!state.vaultExists || !state.confirmResetOpen) return
  await runExclusive(ctx, 'reset', async () => {
    await ctx.resetVault()
    ctx.dispatch({
      type: 'operationSucceeded',
      clearVaultExists: true,
      notice: 'Archivio locale azzerato. Ora puoi creare un nuovo archivio o ripristinare una copia cifrata.',
    })
    ctx.onInputsCleared?.()
  })
}
