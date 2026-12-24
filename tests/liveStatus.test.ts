import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { Ledger } from '../src/ledgerVault.ts'

describe('LiveStatus component and persistent live regions across core views', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { LiveStatus } = await vite.ssrLoadModule('/src/LiveStatus.tsx')
  const { PrivateLedger } = await vite.ssrLoadModule('/src/PrivateLedger.tsx')
  const { Portfolio } = await vite.ssrLoadModule('/src/Portfolio.tsx')
  const { RevolutInvestments } = await vite.ssrLoadModule('/src/RevolutInvestments.tsx')
  const { RevolutValuation } = await vite.ssrLoadModule('/src/RevolutValuation.tsx')
  const { LocalCopilotDrawer } = await vite.ssrLoadModule('/src/LocalCopilot.tsx')

  test('LiveStatus renders persistent polite and assertive containers when idle and populated', () => {
    const emptyPolite = renderToStaticMarkup(React.createElement(LiveStatus, { message: '' }))
    assert.match(emptyPolite, /role="status"/)
    assert.match(emptyPolite, /aria-live="polite"/)
    assert.match(emptyPolite, /aria-atomic="true"/)
    assert.match(emptyPolite, /class="sr-only"/)

    const populatedPolite = renderToStaticMarkup(
      React.createElement(LiveStatus, { message: 'Salvato nell’archivio privato.' }),
    )
    assert.match(populatedPolite, /role="status"/)
    assert.match(populatedPolite, /aria-live="polite"/)
    assert.match(populatedPolite, /aria-atomic="true"/)
    assert.doesNotMatch(populatedPolite, /class="sr-only"/)
    assert.match(populatedPolite, /Salvato nell’archivio privato\./)

    const hiddenPolite = renderToStaticMarkup(
      React.createElement(LiveStatus, { message: 'Elaborazione in corso…', visuallyHidden: true }),
    )
    assert.match(hiddenPolite, /role="status"/)
    assert.match(hiddenPolite, /class="sr-only"/)
    assert.match(hiddenPolite, /Elaborazione in corso…/)

    const emptyAssertive = renderToStaticMarkup(
      React.createElement(LiveStatus, {
        message: '',
        politeness: 'assertive',
        className: 'operational-alert',
      }),
    )
    assert.match(emptyAssertive, /role="alert"/)
    assert.match(emptyAssertive, /aria-live="assertive"/)
    assert.match(emptyAssertive, /aria-atomic="true"/)
    assert.match(emptyAssertive, /class="sr-only"/)

    const populatedAssertive = renderToStaticMarkup(
      React.createElement(LiveStatus, {
        message: 'Errore di salvataggio.',
        politeness: 'assertive',
        className: 'operational-alert',
      }),
    )
    assert.match(populatedAssertive, /role="alert"/)
    assert.match(populatedAssertive, /aria-live="assertive"/)
    assert.match(populatedAssertive, /class="operational-alert"/)
    assert.match(populatedAssertive, /Errore di salvataggio\./)
  })

  test('src/index.css defines .sr-only with clip-path and overflow without display:none or visibility:hidden', () => {
    const css = readFileSync(path.join(process.cwd(), 'src/index.css'), 'utf8')
    const match = css.match(/\.sr-only\s*\{([^}]+)\}/)
    assert.ok(match, '.sr-only rule must exist in src/index.css')
    const body = match[1]
    assert.match(body, /clip-path\s*:/i)
    assert.match(body, /overflow\s*:\s*hidden/i)
    assert.doesNotMatch(body, /display\s*:\s*none/i)
    assert.doesNotMatch(body, /visibility\s*:\s*hidden/i)
  })

  test('all five core views pre-mount persistent live regions on initial render', () => {
    const ledger: Ledger = {
      accounts: [{ id: 'acc-1', name: 'Conto Test', provider: 'ING', opening: 100_000 }],
      movements: [],
      spaces: [],
    }
    const vault = { ledger, save: async () => {} }

    const ledgerProps = {
      vault,
      saving: false,
      onLock: () => {},
      onCommit: async () => {},
      canUndo: false,
      canRedo: false,
      onUndo: async () => {},
      onRedo: async () => {},
      statusNotice: '',
      statusError: '',
      onDismissStatus: () => {},
    }

    const ledgerSpeseHtml = renderToStaticMarkup(
      React.createElement(PrivateLedger, {
        page: 'Spese',
        ...ledgerProps,
      }),
    )
    assert.match(ledgerSpeseHtml, /role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/)
    assert.ok(
      (ledgerSpeseHtml.match(/role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/g) ?? [])
        .length >= 2,
      'PrivateLedger (Spese) should pre-mount notice and debounced date-filter polite live regions',
    )

    const ledgerContiHtml = renderToStaticMarkup(
      React.createElement(PrivateLedger, {
        page: 'Conti',
        ...ledgerProps,
      }),
    )
    assert.ok(
      (
        ledgerContiHtml.match(/role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/g) ??
        []
      ).length >= 2,
      'PrivateLedger (Conti) should pre-mount ledger and CsvImportWizard assertive live regions',
    )

    const portfolioHtml = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: false,
        save: async () => {},
      }),
    )
    assert.match(portfolioHtml, /role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/)
    assert.ok(
      (portfolioHtml.match(/role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/g) ?? [])
        .length >= 2,
      'Portfolio should pre-mount notice and preview polite live regions',
    )

    const revolutInvHtml = renderToStaticMarkup(
      React.createElement(RevolutInvestments, {
        save: async () => {},
      }),
    )
    assert.ok(
      (revolutInvHtml.match(/role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/g) ?? [])
        .length >= 2,
      'RevolutInvestments should pre-mount error and anomaly-warning assertive live regions',
    )
    assert.match(revolutInvHtml, /role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/)

    const revolutValHtml = renderToStaticMarkup(
      React.createElement(RevolutValuation, {
        save: async () => {},
      }),
    )
    assert.ok(
      (revolutValHtml.match(/role="alert"[^>]*aria-live="assertive"[^>]*aria-atomic="true"/g) ?? [])
        .length >= 3,
      'RevolutValuation should pre-mount error, blockers, and stale-warning assertive live regions',
    )
    assert.match(revolutValHtml, /role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/)

    const copilotHtml = renderToStaticMarkup(
      React.createElement(LocalCopilotDrawer, {
        context: '{}',
        scopeLabel: 'Contesto: prova',
        onClose: () => {},
      }),
    )
    assert.match(copilotHtml, /role="status"[^>]*aria-live="polite"[^>]*aria-atomic="true"/)
    assert.match(copilotHtml, /role="log"[^>]*aria-live="polite"/)
  })

  test('no conditional role="alert" or role="status" JSX mounts remain in the five core views', () => {
    const files = [
      'src/PrivateLedger.tsx',
      'src/CsvImportWizard.tsx',
      'src/Portfolio.tsx',
      'src/RevolutInvestments.tsx',
      'src/RevolutValuation.tsx',
      'src/LocalCopilot.tsx',
    ]
    for (const file of files) {
      const source = readFileSync(path.join(process.cwd(), file), 'utf8')
      assert.doesNotMatch(
        source,
        /role="(alert|status)"/,
        `${file} should delegate status/alert live regions to LiveStatus`,
      )
    }
  })
})
