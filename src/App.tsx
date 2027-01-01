import { demoVault } from './demo'
import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import './controls.css'
import { Portfolio } from './Portfolio'
import { PrivateLedger } from './PrivateLedger'
import { ForecastStudio } from './ForecastStudio'
import { VaultGate } from './VaultGate'
import type { Ledger, unlockVault } from './ledgerVault'
import { createSampleLedger } from './sampleLedger'
import {
  emptyHistory,
  popRedo,
  popUndo,
  pushHistory,
  updateHistorySnapshots,
} from './ledgerOperations'
import type { LedgerHistory } from './ledgerOperations'
import { probeLocalCopilotAvailability } from './localCopilotModel'
import { nativeStorage } from './vaultStorage'
import { EMPTY_MOVEMENT_FILTERS } from './privateLedgerDerivations'
import type { MovementFilters } from './privateLedgerDerivations'
import { formatDocumentTitle } from './documentTitle'
import { Icon } from './Icon'
import type { IconName } from './Icon'

type Vault = Awaited<ReturnType<typeof unlockVault>>

const navItems: [string, IconName][] = [
  ['Panoramica', 'home'],
  ['Conti', 'wallet'],
  ['Spese', 'pie'],
  ['Portafoglio', 'chart'],
  ['Condivisi', 'users'],
  ['Previsioni', 'sparkle'],
]
const MOBILE_QUERY = '(max-width: 760px)'
const TOAST_DURATION_MS = 6000
const BUSY_RETRY_MS = 25

function scrollToPageTop() {
  if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' })
  }
}

type VaultFocusTarget = 'portfolio' | 'ledger-unlocked' | 'vault-locked' | null

function App() {
  const demo = import.meta.env.MODE === 'demo'
  const [activeNav, setActiveNav] = useState(demo ? 'Spese' : 'Panoramica')
  const [vault, setVault] = useState<Vault | undefined>(() => (demo ? demoVault() : undefined))
  const [vaultFocus, setVaultFocus] = useState<VaultFocusTarget>(null)
  const [isDemo, setIsDemo] = useState(false)
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null)
  const toastSeqRef = useRef(0)
  const [movementFilters, setMovementFilters] = useState<MovementFilters>(EMPTY_MOVEMENT_FILTERS)
  const [history, setHistory] = useState<LedgerHistory>(() => emptyHistory())
  const [saving, setSaving] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')
  const [statusError, setStatusError] = useState('')
  const locked = !vault
  const isVaultUnlocked = Boolean(vault)
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_QUERY).matches
      : false,
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const drawerOpen = !locked && menuOpen
  const [copilotAvailable, setCopilotAvailable] = useState(false)
  const [copilotOpen, setCopilotOpen] = useState(false)

  const vaultRef = useRef<Vault | undefined>(vault)
  const historyRef = useRef<LedgerHistory>(history)
  const busyRef = useRef(false)
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)

  const handleUnlock = useCallback(
    (unlocked: Vault) => {
      const cleared = emptyHistory()
      if (!vaultRef.current) {
        setVaultFocus(
          activeNav === 'Portafoglio' || activeNav === 'Previsioni'
            ? 'portfolio'
            : 'ledger-unlocked',
        )
      }
      vaultRef.current = unlocked
      historyRef.current = cleared
      setMenuOpen(false)
      setVault(unlocked)
      setIsDemo(false)
      setHistory(cleared)
      setStatusNotice('')
      setStatusError('')
      setToast(null)
    },
    [activeNav],
  )

  const handleLock = useCallback(() => {
    const cleared = emptyHistory()
    vaultRef.current = undefined
    historyRef.current = cleared
    setMenuOpen(false)
    setCopilotOpen(false)
    setVault(undefined)
    setIsDemo(false)
    setHistory(cleared)
    setMovementFilters(EMPTY_MOVEMENT_FILTERS)
    setStatusNotice('')
    setStatusError('')
    setVaultFocus('vault-locked')
    setMenuOpen(false)
  }, [])

  const startDemo = useCallback(() => {
    const initialLedger = createSampleLedger()
    let currentLedger = initialLedger
    const save = async (next: Ledger, previous: Ledger = currentLedger) => {
      if (previous !== currentLedger) {
        throw new Error('Archivio aggiornato durante l’operazione. Riprova.')
      }
      currentLedger = next
    }
    const demoVault: Vault = { ledger: initialLedger, save, changePassphrase: async () => {} }
    const cleared = emptyHistory()
    vaultRef.current = demoVault
    historyRef.current = cleared
    setVault(demoVault)
    setIsDemo(true)
    setHistory(cleared)
    setStatusNotice('')
    setStatusError('')
    setActiveNav('Panoramica')
    setMenuOpen(false)
  }, [])

  const exitDemo = useCallback(() => {
    const cleared = emptyHistory()
    vaultRef.current = undefined
    historyRef.current = cleared
    setVault(undefined)
    setIsDemo(false)
    setHistory(cleared)
    setStatusNotice('')
    setStatusError('')
    setActiveNav('Panoramica')
    setMenuOpen(false)
    setToast(null)
  }, [])

  const commitLedger = useCallback(async (next: Ledger, label: string) => {
    const currentVault = vaultRef.current
    if (!currentVault) throw new Error('Archivio bloccato.')
    if (busyRef.current) throw new Error('Operazione già in corso.')
    busyRef.current = true
    setSaving(true)
    setStatusError('')
    try {
      await currentVault.save(next, currentVault.ledger)
      if (vaultRef.current?.save !== currentVault.save) return
      const updatedVault: Vault = { ...currentVault, ledger: next }
      const nextHistory = pushHistory(historyRef.current, currentVault.ledger, label)
      vaultRef.current = updatedVault
      historyRef.current = nextHistory
      setVault(updatedVault)
      setHistory(nextHistory)
      setStatusNotice(label)
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }, [])

  // With a label the change is an undoable step; without one it is a preference that undo and redo must keep.
  // Changes wait for their turn, so a preference saved in the background never collides with another operation.
  const saveLedgerUpdate = useCallback((updater: (current: Ledger) => Ledger, label?: string) => {
    const save = vaultRef.current?.save
    const task = saveQueueRef.current.then(async () => {
      while (busyRef.current) await new Promise((resolve) => setTimeout(resolve, BUSY_RETRY_MS))
      const currentVault = vaultRef.current
      if (!currentVault || currentVault.save !== save) return
      busyRef.current = true
      if (label) setSaving(true)
      try {
        const next = updater(currentVault.ledger)
        await currentVault.save(next, currentVault.ledger)
        if (vaultRef.current?.save !== currentVault.save) return
        const updatedVault: Vault = { ...currentVault, ledger: next }
        const nextHistory = label
          ? pushHistory(historyRef.current, currentVault.ledger, label)
          : updateHistorySnapshots(historyRef.current, updater)
        vaultRef.current = updatedVault
        historyRef.current = nextHistory
        setVault(updatedVault)
        setHistory(nextHistory)
        // "Annulla" next to the notice undoes the last step, so the notice must name that step.
        if (label) {
          setStatusNotice(label)
          setStatusError('')
        }
      } finally {
        busyRef.current = false
        if (label) setSaving(false)
      }
    })
    saveQueueRef.current = task.catch(() => {})
    return task
  }, [])

  const notify = useCallback((message: string) => {
    toastSeqRef.current += 1
    setToast({ id: toastSeqRef.current, message })
  }, [])

  // Previsioni and Portafoglio have no ledger notice bar, so undo and redo answer with a toast.
  const hasNoticeBar = activeNav !== 'Previsioni' && activeNav !== 'Portafoglio'
  const reportHistoryStep = useCallback(
    (message: string, failed = false) => {
      if (!hasNoticeBar) notify(message)
      else if (failed) setStatusError(message)
      else setStatusNotice(message)
    },
    [hasNoticeBar, notify],
  )

  const handleUndo = useCallback(async () => {
    const currentVault = vaultRef.current
    if (!currentVault || busyRef.current) return
    const step = popUndo(historyRef.current, currentVault.ledger)
    if (!step) return
    busyRef.current = true
    setSaving(true)
    setStatusError('')
    try {
      await currentVault.save(step.target.ledger, currentVault.ledger)
      if (vaultRef.current?.save !== currentVault.save) return
      const updatedVault: Vault = { ...currentVault, ledger: step.target.ledger }
      vaultRef.current = updatedVault
      historyRef.current = step.history
      setVault(updatedVault)
      setHistory(step.history)
      reportHistoryStep(`Annullato: ${step.target.label}`)
    } catch (err) {
      reportHistoryStep(err instanceof Error ? err.message : 'Annullamento non riuscito', true)
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }, [reportHistoryStep])

  const handleRedo = useCallback(async () => {
    const currentVault = vaultRef.current
    if (!currentVault || busyRef.current) return
    const step = popRedo(historyRef.current, currentVault.ledger)
    if (!step) return
    busyRef.current = true
    setSaving(true)
    setStatusError('')
    try {
      await currentVault.save(step.target.ledger, currentVault.ledger)
      if (vaultRef.current?.save !== currentVault.save) return
      const updatedVault: Vault = { ...currentVault, ledger: step.target.ledger }
      vaultRef.current = updatedVault
      historyRef.current = step.history
      setVault(updatedVault)
      setHistory(step.history)
      reportHistoryStep(`Ripristinato: ${step.target.label}`)
    } catch (err) {
      reportHistoryStep(err instanceof Error ? err.message : 'Ripristino non riuscito', true)
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }, [reportHistoryStep])

  useEffect(() => {
    if (!vault) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return
      }
      const mod = (event.metaKey || event.ctrlKey) && !event.altKey
      if (!mod || event.key.toLowerCase() !== 'z') return
      event.preventDefault()
      if (event.shiftKey) void handleRedo()
      else void handleUndo()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [vault, handleUndo, handleRedo])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), TOAST_DURATION_MS)
    return () => window.clearTimeout(timer)
  }, [toast])

  useEffect(() => {
    if (nativeStorage) return
    let active = true
    void probeLocalCopilotAvailability({ nativeStorage }).then((available) => {
      if (active) setCopilotAvailable(available)
    })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    document.title = formatDocumentTitle(activeNav, isVaultUnlocked)
  }, [activeNav, isVaultUnlocked])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mediaQuery = window.matchMedia(MOBILE_QUERY)
    const onChange = (event: MediaQueryListEvent) => {
      setIsMobile(event.matches)
      if (!event.matches) setMenuOpen(false)
    }
    mediaQuery.addEventListener('change', onChange)
    return () => mediaQuery.removeEventListener('change', onChange)
  }, [])

  useEffect(() => {
    if (!isMobile || !drawerOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setMenuOpen(false)
      menuButtonRef.current?.focus({ preventScroll: true })
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isMobile, drawerOpen])

  const clearVaultFocus = useCallback(() => setVaultFocus(null), [])

  const toggleCopilot = useCallback(() => setCopilotOpen((open) => !open), [])
  const closeCopilot = useCallback(() => setCopilotOpen(false), [])

  const navigateTo = useCallback((target: string) => {
    setVaultFocus(null)
    setActiveNav(target)
    scrollToPageTop()
    if (target === 'Profilo') setCopilotOpen(false)
  }, [])

  function selectNav(target: string, moveFocusToWorkspace = false) {
    if (locked) return
    setVaultFocus(null)
    setActiveNav(target)
    scrollToPageTop()
    if (target === 'Profilo') closeCopilot()
    if (isMobile) {
      setMenuOpen(false)
      if (moveFocusToWorkspace) {
        requestAnimationFrame(() => workspaceRef.current?.focus({ preventScroll: true }))
      }
    }
  }

  async function saveLedgerPatch(patch: Partial<Ledger>, label: string) {
    const currentVault = vaultRef.current
    if (!currentVault) throw new Error('Archivio bloccato.')
    await commitLedger({ ...currentVault.ledger, ...patch }, label)
  }
  const brandButton = (
    <button
      type="button"
      className="brand"
      disabled={locked}
      onClick={() => selectNav('Panoramica')}
      aria-label="Orizzonte, vai alla panoramica"
    >
      <span className="brand-mark" />
      Orizzonte
    </button>
  )

  const profileStatus = isDemo
    ? 'Modalità esempio'
    : vault
      ? 'Archivio aperto'
      : 'Accesso e privacy'
  const profileButton = (
    <button
      type="button"
      disabled={locked}
      className={!locked && activeNav === 'Profilo' ? 'profile active' : 'profile'}
      aria-current={!locked && activeNav === 'Profilo' ? 'page' : undefined}
      title={profileStatus}
      onClick={() => selectNav('Profilo')}
    >
      <span className="profile-icon">
        <Icon name="lock" />
        {vault && <span className="vault-status-dot" aria-hidden="true" />}
      </span>
      <span>
        <strong>Profilo</strong>
        <small>{profileStatus}</small>
      </span>
    </button>
  )

  const navDrawer = (
    <nav
      id="primary-nav"
      aria-label={locked ? 'Navigazione principale (bloccata)' : 'Navigazione principale'}
      hidden={isMobile && !drawerOpen}
    >
      {navItems.map(([label, icon]) => (
        <button
          key={label}
          type="button"
          disabled={locked}
          onClick={() => selectNav(label, true)}
          className={!locked && activeNav === label ? 'nav-item active' : 'nav-item'}
          aria-current={!locked && activeNav === label ? 'page' : undefined}
        >
          <Icon name={icon} />
          <span className="nav-label">{label}</span>
          {locked && (
            <span className="nav-lock" aria-hidden="true">
              <Icon name="lock" size={14} />
            </span>
          )}
        </button>
      ))}
    </nav>
  )

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Salta al contenuto principale
      </a>
      <aside className="sidebar">
        {isMobile ? (
          <>
            <div className="sidebar-bar">
              {brandButton}
              {locked ? (
                <span className="sidebar-lock-badge">
                  <Icon name="lock" size={14} />
                  <span>Archivio bloccato</span>
                </span>
              ) : (
                <div className="sidebar-actions">
                  {profileButton}
                  <button
                    ref={menuButtonRef}
                    type="button"
                    className="menu-toggle"
                    aria-expanded={drawerOpen}
                    aria-controls="primary-nav"
                    onClick={() => setMenuOpen((open) => !open)}
                  >
                    <Icon name={drawerOpen ? 'close' : 'menu'} size={16} />
                    <span>Menu</span>
                  </button>
                </div>
              )}
            </div>
            {!locked && navDrawer}
          </>
        ) : (
          <>
            {brandButton}
            {navDrawer}
            <div className="sidebar-footer">
              {locked && <p className="sidebar-lock-note">Sblocca l’archivio per navigare</p>}
              {profileButton}
            </div>
          </>
        )}
      </aside>
      <main id="main-content" className="workspace" ref={workspaceRef} tabIndex={-1}>
        {demo && (
          <p role="status">
            Demo · dati di esempio. Le modifiche durano fino alla chiusura della pagina.
          </p>
        )}
        {vault && toast && (
          <div className="status-toast" role="status" aria-live="polite">
            <div className="status-toast-content">
              <svg
                aria-hidden="true"
                className="status-toast-icon"
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M9 12.75 11.25 15 15 9.75M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" />
              </svg>
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              className="status-toast-close"
              aria-label="Chiudi notifica"
              onClick={() => setToast(null)}
            >
              <Icon name="close" size={16} />
            </button>
          </div>
        )}
        {!vault ? (
          demo ? (
            <button onClick={() => handleUnlock(demoVault())}>Riavvia demo</button>
          ) : (
            <VaultGate
              onUnlock={handleUnlock}
              focusHeading={vaultFocus === 'vault-locked'}
              onFocusHandled={clearVaultFocus}
              onStartDemo={startDemo}
            />
          )
        ) : activeNav === 'Previsioni' ? (
          <ForecastStudio
            ledger={vault.ledger}
            save={saveLedgerUpdate}
            saving={saving}
            isDemo={isDemo}
            onExitDemo={exitDemo}
            onLock={handleLock}
            onNotify={notify}
            focusHeading={vaultFocus === 'portfolio'}
            onFocusHandled={clearVaultFocus}
            copilotAvailable={copilotAvailable}
            copilotOpen={copilotOpen}
            onToggleCopilot={toggleCopilot}
            onCloseCopilot={closeCopilot}
          />
        ) : activeNav === 'Portafoglio' ? (
          <div className="investment">
            <Portfolio
              showForecast={false}
              copilotAvailable={copilotAvailable}
              copilotOpen={copilotOpen}
              onToggleCopilot={toggleCopilot}
              onCloseCopilot={closeCopilot}
              report={vault.ledger.portfolio}
              isDemo={isDemo}
              onExitDemo={exitDemo}
              onNavigate={navigateTo}
              onLock={handleLock}
              onNotify={notify}
              focusHeading={vaultFocus === 'portfolio'}
              onFocusHandled={clearVaultFocus}
              manualAccounts={vault.ledger.manualPortfolio ?? []}
              save={(portfolio, manualPortfolio) =>
                saveLedgerPatch(
                  { portfolio, ...(manualPortfolio && { manualPortfolio }) },
                  'Report portafoglio aggiornato.',
                )
              }
              saveManualPortfolio={(manualPortfolio, portfolio) =>
                saveLedgerPatch({ manualPortfolio, portfolio }, 'Portafoglio aggiornato.')
              }
              revolutSnapshot={vault.ledger.revolutInvestments}
              revolutValuation={vault.ledger.revolutValuation}
              saveRevolutSnapshot={(revolutInvestments) =>
                saveLedgerPatch({ revolutInvestments }, 'Snapshot Revolut aggiornato.')
              }
              saveRevolutValuation={(portfolio, revolutValuation, manualPortfolio) =>
                saveLedgerPatch(
                  { portfolio, revolutValuation, ...(manualPortfolio && { manualPortfolio }) },
                  'Valorizzazione Revolut salvata.',
                )
              }
            />
          </div>
        ) : (
          <PrivateLedger
            page={activeNav}
            vault={vault}
            isDemo={isDemo}
            saving={saving}
            filters={movementFilters}
            onFiltersChange={setMovementFilters}
            focusHeading={vaultFocus === 'ledger-unlocked'}
            onFocusHandled={clearVaultFocus}
            onLock={handleLock}
            onExitDemo={exitDemo}
            onNavigate={navigateTo}
            onCommit={commitLedger}
            canUndo={history.past.length > 0}
            canRedo={history.future.length > 0}
            undoLabel={history.past[history.past.length - 1]?.label}
            redoLabel={history.future[history.future.length - 1]?.label}
            onUndo={handleUndo}
            onRedo={handleRedo}
            statusNotice={statusNotice}
            statusError={statusError}
            onDismissStatus={() => {
              setStatusNotice('')
              setStatusError('')
            }}
            copilotAvailable={copilotAvailable}
            copilotOpen={copilotOpen}
            onToggleCopilot={toggleCopilot}
            onCloseCopilot={closeCopilot}
          />
        )}
      </main>
    </div>
  )
}

export default App
