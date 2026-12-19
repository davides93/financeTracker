import { RevolutValuation } from './RevolutValuation'
import { RevolutInvestments } from './RevolutInvestments'
import { useCallback, useEffect, useRef, useState } from 'react'
import './App.css'
import { Portfolio } from './Portfolio'
import { PrivateLedger } from './PrivateLedger'
import { VaultGate } from './VaultGate'
import type { Ledger, unlockVault } from './ledgerVault'
import { createSampleLedger } from './sampleLedger'
import { emptyHistory, popRedo, popUndo, pushHistory } from './ledgerOperations'
import type { LedgerHistory } from './ledgerOperations'

type Vault = Awaited<ReturnType<typeof unlockVault>>
type IconName = 'home' | 'wallet' | 'pie' | 'chart' | 'sparkle' | 'plus' | 'arrow' | 'close' | 'calendar' | 'users' | 'lock' | 'repeat' | 'check' | 'menu'

const Icon = ({ name, size = 19 }: { name: IconName; size?: number }) => {
  const paths: Record<IconName, React.ReactNode> = {
    home: <><path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-9Z" /><path d="M9 21v-6h6v6" /></>,
    wallet: <><rect x="3" y="6" width="18" height="14" rx="2" /><path d="M3 10h18M16 15h2" /><path d="M6 6V4h10v2" /></>,
    pie: <><path d="M20.9 12A9 9 0 1 1 12 3v9h8.9Z" /><path d="M15 3.3A9 9 0 0 1 20.7 9H15V3.3Z" /></>,
    chart: <><path d="M3 3v18h18" /><path d="m7 16 4-5 3 3 6-8" /><path d="M16 6h4v4" /></>,
    sparkle: <><path d="m12 3-1.4 5.6L5 10l5.6 1.4L12 17l1.4-5.6L19 10l-5.6-1.4L12 3Z" /><path d="m19 15-.7 2.3L16 18l2.3.7L19 21l.7-2.3L22 18l-2.3-.7L19 15Z" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>, arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>, close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
    users: <><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" /></>,
    lock: <><rect x="4" y="10" width="16" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3M12 15v2" /></>,
    repeat: <><path d="m17 1 4 4-4 4" /><path d="M3 11V9a4 4 0 0 1 4-4h14" /><path d="m7 23-4-4 4-4" /><path d="M21 13v2a4 4 0 0 1-4 4H3" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    menu: <><path d="M4 6h16M4 12h16M4 18h16" /></>,
  }
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

const navItems: [string, IconName][] = [['Panoramica', 'home'], ['Conti', 'wallet'], ['Spese', 'pie'], ['Portafoglio', 'chart'], ['Condivisi', 'users'], ['Previsioni', 'sparkle']]
const MOBILE_QUERY = '(max-width: 760px)'

function App() {
  const [activeNav, setActiveNav] = useState('Panoramica')
  const [vault, setVault] = useState<Vault>()
  const [isDemo, setIsDemo] = useState(false)
  const locked = !vault
  const [history, setHistory] = useState<LedgerHistory>(() => emptyHistory())
  const [saving, setSaving] = useState(false)
  const [statusNotice, setStatusNotice] = useState('')
  const [statusError, setStatusError] = useState('')
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_QUERY).matches
      : false
  )
  const [menuOpen, setMenuOpen] = useState(false)

  const vaultRef = useRef<Vault | undefined>(undefined)
  const historyRef = useRef<LedgerHistory>(history)
  const busyRef = useRef(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)

  const handleUnlock = useCallback((unlocked: Vault) => {
    const cleared = emptyHistory()
    vaultRef.current = unlocked
    historyRef.current = cleared
    setVault(unlocked)
    setIsDemo(false)
    setHistory(cleared)
    setStatusNotice('')
    setStatusError('')
  }, [])

  const handleLock = useCallback(() => {
    const cleared = emptyHistory()
    vaultRef.current = undefined
    historyRef.current = cleared
    setVault(undefined)
    setIsDemo(false)
    setHistory(cleared)
    setStatusNotice('')
    setStatusError('')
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
    const demoVault: Vault = { ledger: initialLedger, save }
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
    if (!isMobile || !menuOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      setMenuOpen(false)
      menuButtonRef.current?.focus()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isMobile, menuOpen])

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

  const brandButton = (
    <button type="button" className="brand" disabled={locked} onClick={() => selectNav('Panoramica')} aria-label="Vai alla panoramica">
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
      <span><strong>Profilo</strong><small>{isDemo ? 'Modalità esempio' : vault ? 'Archivio aperto' : 'Accesso e privacy'}</small></span>
    </button>
  )

  const navDrawer = (
    <nav id="primary-nav" aria-label={locked ? 'Navigazione principale (bloccata)' : 'Navigazione principale'} hidden={isMobile && !menuOpen}>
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
            <div className="sidebar-actions">
              {profileButton}
              <button
                ref={menuButtonRef}
                type="button"
                className="menu-toggle"
                aria-expanded={menuOpen}
                aria-controls="primary-nav"
                onClick={() => setMenuOpen(open => !open)}
              >
                <Icon name={menuOpen ? 'close' : 'menu'} size={16} />
                <span>Menu</span>
              </button>
            </div>
          </div>
          {navDrawer}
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
    <section className="workspace" ref={workspaceRef} tabIndex={-1}>{!vault
      ? <VaultGate onUnlock={handleUnlock} onStartDemo={startDemo} />
      : (activeNav === 'Portafoglio' || activeNav === 'Previsioni')
        ? <><Portfolio showForecast={activeNav === 'Previsioni'} report={vault.ledger.portfolio} isDemo={isDemo} onExitDemo={exitDemo} onNavigate={setActiveNav} save={async report => {
            await commitLedger({ ...vault.ledger, portfolio: report }, 'Report portafoglio aggiornato.')
          }} />
          {activeNav === 'Portafoglio' && <RevolutInvestments snapshot={vault.ledger.revolutInvestments} save={async revolutInvestments => {
            await commitLedger({ ...vault.ledger, revolutInvestments }, 'Snapshot Revolut aggiornato.')
          }} />}
          {activeNav === 'Portafoglio' && <RevolutValuation snapshot={vault.ledger.revolutInvestments} report={vault.ledger.portfolio} saved={vault.ledger.revolutValuation} save={async (portfolio, revolutValuation) => {
            await commitLedger({ ...vault.ledger, portfolio, revolutValuation }, 'Valorizzazione Revolut salvata.')
          }} />}
        </>
        : <PrivateLedger
            page={activeNav}
            vault={vault}
            isDemo={isDemo}
            saving={saving}
            onLock={handleLock}
            onExitDemo={exitDemo}
            onNavigate={setActiveNav}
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
