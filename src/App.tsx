import { RevolutValuation } from './RevolutValuation'
import { RevolutInvestments } from './RevolutInvestments'
import { useEffect, useRef, useState } from 'react'
import './App.css'
import { Portfolio } from './Portfolio'
import { PrivateLedger } from './PrivateLedger'
import { VaultGate } from './VaultGate'
import type { unlockVault } from './ledgerVault'
import { Icon } from './Icon'
import type { IconName } from './Icon'

const navItems: [string, IconName][] = [['Panoramica', 'home'], ['Conti', 'wallet'], ['Spese', 'pie'], ['Portafoglio', 'chart'], ['Condivisi', 'users'], ['Previsioni', 'sparkle']]
const MOBILE_QUERY = '(max-width: 760px)'

function App() {
  const [activeNav, setActiveNav] = useState('Panoramica')
  const [vault, setVault] = useState<Awaited<ReturnType<typeof unlockVault>>>()
  const locked = !vault
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(MOBILE_QUERY).matches
      : false
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const workspaceRef = useRef<HTMLElement>(null)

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
      <span><strong>Profilo</strong><small>{vault ? 'Archivio aperto' : 'Accesso e privacy'}</small></span>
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
      ? <VaultGate onUnlock={setVault} />
      : (activeNav === 'Portafoglio' || activeNav === 'Previsioni')
        ? <><Portfolio showForecast={activeNav === 'Previsioni'} report={vault.ledger.portfolio} onNavigate={setActiveNav} save={async report => {
            const ledger = { ...vault.ledger, portfolio: report }
            await vault.save(ledger, vault.ledger)
            setVault(current => current?.save === vault.save ? { ...vault, ledger } : current)
          }} />
          {activeNav === 'Portafoglio' && <RevolutInvestments snapshot={vault.ledger.revolutInvestments} save={async revolutInvestments => {
            const ledger = { ...vault.ledger, revolutInvestments }
            await vault.save(ledger, vault.ledger)
            setVault(current => current?.save === vault.save ? { ...vault, ledger } : current)
          }} />}
          {activeNav === 'Portafoglio' && <RevolutValuation snapshot={vault.ledger.revolutInvestments} report={vault.ledger.portfolio} saved={vault.ledger.revolutValuation} save={async (portfolio, revolutValuation) => {
            const ledger = { ...vault.ledger, portfolio, revolutValuation }
            await vault.save(ledger, vault.ledger)
            setVault(current => current?.save === vault.save ? { ...vault, ledger } : current)
          }} />}
        </>
        : <PrivateLedger page={activeNav} vault={vault} onUnlock={setVault} onLock={() => setVault(undefined)} onNavigate={setActiveNav} />}
    </section>
  </main>
}

export default App
