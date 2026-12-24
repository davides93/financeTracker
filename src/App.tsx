import { demoVault } from './demo'
import { RevolutValuation } from './RevolutValuation'
import { RevolutInvestments } from './RevolutInvestments'
import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import './controls.css'
import { Portfolio } from './Portfolio'
import { PrivateLedger } from './PrivateLedger'
import { VaultGate } from './VaultGate'
import type { Ledger, unlockVault } from './ledgerVault'
import { emptyHistory, popRedo, popUndo, pushHistory } from './ledgerOperations'
import type { LedgerHistory } from './ledgerOperations'
import { formatDocumentTitle } from './documentTitle'
import { Icon } from './Icon'
import type { IconName } from './Icon'

type Vault = Awaited<ReturnType<typeof unlockVault>>

const navItems: [string, IconName][] = [['Panoramica', 'home'], ['Conti', 'wallet'], ['Spese', 'pie'], ['Portafoglio', 'chart'], ['Condivisi', 'users'], ['Previsioni', 'sparkle']]
const MOBILE_QUERY = '(max-width: 760px)'
const TOAST_DURATION_MS = 6000

function App() {
  const demo = import.meta.env.MODE === 'demo'
  const [activeNav, setActiveNav] = useState(demo ? 'Spese' : 'Panoramica')
  const [vault, setVault] = useState<Vault | undefined>(() => demo ? demoVault() : undefined)
  const [toast, setToast] = useState<{ id: number; message: string } | null>(null)
  const toastSeqRef = useRef(0)
  const [history, setHistory] = useState<LedgerHistory>(() => emptyHistory())
  const [saving, setSaving] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')
  const [statusError, setStatusError] = useState('')
  const locked = !vault
  const isVaultUnlocked = Boolean(vault)
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_QUERY).matches
      : false
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const drawerOpen = !locked && menuOpen

  const vaultRef = useRef<Vault | undefined>(vault)
  const historyRef = useRef<LedgerHistory>(history)
  const busyRef = useRef(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)

  const handleUnlock = useCallback((unlocked: Vault) => {
    const cleared = emptyHistory()
    vaultRef.current = unlocked
    historyRef.current = cleared
    setMenuOpen(false)
    setVault(unlocked)
    setHistory(cleared)
    setStatusNotice('')
    setStatusError('')
    setToast(null)
  }, [])

  const handleLock = useCallback(() => {
    const cleared = emptyHistory()
    vaultRef.current = undefined
    historyRef.current = cleared
    setMenuOpen(false)
    setVault(undefined)
    setHistory(cleared)
    setStatusNotice('')
    setStatusError('')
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
      setStatusNotice(`Annullato: ${step.target.label}`)
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Annullamento non riuscito')
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }, [])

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
      setStatusNotice(`Ripristinato: ${step.target.label}`)
    } catch (err) {
      setStatusError(err instanceof Error ? err.message : 'Ripristino non riuscito')
    } finally {
      busyRef.current = false
      setSaving(false)
    }
  }, [])

  useEffect(() => {
    if (!vault) return
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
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

  const notify = useCallback((message: string) => {
    toastSeqRef.current += 1
    setToast({ id: toastSeqRef.current, message })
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
      menuButtonRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isMobile, drawerOpen])

  function selectNav(target: string, moveFocusToWorkspace = false) {
    if (locked) return
    setActiveNav(target)
    if (isMobile) {
      setMenuOpen(false)
      if (moveFocusToWorkspace) {
        requestAnimationFrame(() => workspaceRef.current?.focus())
      }
    }
  }

  async function saveLedgerPatch(patch: Partial<Ledger>, label: string) {
    const currentVault = vaultRef.current
    if (!currentVault) throw new Error('Archivio bloccato.')
    await commitLedger({ ...currentVault.ledger, ...patch }, label)
  }
  const brandButton = (
    <button type="button" className="brand" disabled={locked} onClick={() => selectNav('Panoramica')} aria-label="Orizzonte, vai alla panoramica">
      <span className="brand-mark" />Orizzonte
    </button>
  )

  const profileButton = (
    <button
      type="button"
      disabled={locked}
      className={!locked && activeNav === 'Profilo' ? 'profile active' : 'profile'}
      aria-current={!locked && activeNav === 'Profilo' ? 'page' : undefined}
      onClick={() => selectNav('Profilo')}
    >
      <Icon name="lock" />
      <span><strong>Profilo</strong><small>{vault ? 'Archivio aperto' : 'Accesso e privacy'}</small></span>
    </button>
  )

  const navDrawer = (
    <nav id="primary-nav" aria-label={locked ? 'Navigazione principale (bloccata)' : 'Navigazione principale'} hidden={isMobile && !drawerOpen}>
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
          {locked && <span className="nav-lock" aria-hidden="true"><Icon name="lock" size={14} /></span>}
        </button>
      ))}
    </nav>
  )

  return <main className="app-shell">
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
                  onClick={() => setMenuOpen(open => !open)}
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
    <section className="workspace" ref={workspaceRef} tabIndex={-1}>
      {demo && <p role="status">Demo · dati di esempio. Le modifiche durano fino alla chiusura della pagina.</p>}
      {vault && toast && (
        <div className="status-toast" role="status" aria-live="polite">
          <div className="status-toast-content">
            <svg aria-hidden="true" className="status-toast-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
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
      {!vault
        ? demo ? <button onClick={() => handleUnlock(demoVault())}>Riavvia demo</button> : <VaultGate onUnlock={handleUnlock} />
        : (activeNav === 'Portafoglio' || activeNav === 'Previsioni')
          ? <><Portfolio
              showForecast={activeNav === 'Previsioni'}
              report={vault.ledger.portfolio}
              onNavigate={target => selectNav(target)}
              onLock={handleLock}
              onNotify={notify}
              save={portfolio => saveLedgerPatch({ portfolio }, 'Report portafoglio aggiornato.')}
            />
            {activeNav === 'Portafoglio' && <RevolutInvestments
              snapshot={vault.ledger.revolutInvestments}
              onNotify={notify}
              save={revolutInvestments => saveLedgerPatch({ revolutInvestments }, 'Snapshot Revolut aggiornato.')}
            />}
            {activeNav === 'Portafoglio' && <RevolutValuation
              snapshot={vault.ledger.revolutInvestments}
              report={vault.ledger.portfolio}
              saved={vault.ledger.revolutValuation}
              onNotify={notify}
              save={(portfolio, revolutValuation) => saveLedgerPatch({ portfolio, revolutValuation }, 'Valorizzazione Revolut salvata.')}
            />}
          </>
          : <PrivateLedger
              page={activeNav}
              vault={vault}
              saving={saving}
              onLock={handleLock}
              onNavigate={target => selectNav(target)}
              onNotify={notify}
              onCommit={commitLedger}
              canUndo={history.past.length > 0}
              canRedo={history.future.length > 0}
              undoLabel={history.past[history.past.length - 1]?.label}
              redoLabel={history.future[history.future.length - 1]?.label}
              onUndo={handleUndo}
              onRedo={handleRedo}
              statusNotice={statusNotice}
              statusError={statusError}
              onDismissStatus={() => { setStatusNotice(''); setStatusError('') }}
            />}
    </section>
  </main>
}

export default App
