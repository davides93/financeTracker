import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { Report } from '../src/portfolioReport.ts'
import type { RevolutSnapshot } from '../src/RevolutInvestments.tsx'

const sampleReport: Report = {
  config: {
    accounts: {
      directa: { initial_eur: 36_420, as_of: '2026-12-12', monthly_eur: 400 },
      revolut: { initial_eur: 12_200, as_of: '2026-12-10', weekly_eur: 100 },
    },
  },
  results: {
    esempio: {
      rates: { directa: 0.05, revolut: 0.04 },
      path: [
        { date: '2026-12-12', total_eur: 48_620, capital_without_returns_eur: 48_620 },
        { date: '2031-12-12', total_eur: 95_000, capital_without_returns_eur: 78_620 },
      ],
      final: { date: '2031-12-12', total_eur: 95_000, capital_without_returns_eur: 78_620 },
    },
  },
  audit: { snapshot_cash_difference_eur: null },
}

const sampleSnapshot: RevolutSnapshot = {
  first_transaction: '2026-01-01',
  last_transaction: '2026-12-10',
  transaction_count: 42,
  realized_pnl_lots: 3,
  positions: [
    { broker_ticker: 'VWCE', quantity: '10', currency: 'EUR', open: true },
    { broker_ticker: 'CLOSED', quantity: '0', currency: 'EUR', open: false },
  ],
  cash: { EUR: '150.00' },
  warnings: [],
  movements: [],
}

describe('Summary-first Portafoglio and import drawer', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { Portfolio } = await vite.ssrLoadModule('/src/Portfolio.tsx')
  const { RevolutValuation } = await vite.ssrLoadModule('/src/RevolutValuation.tsx')

  test('Portafoglio with saved report renders summary first with zero visible import forms by default', () => {
    const html = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: false,
        report: sampleReport,
        save: async () => {},
        revolutSnapshot: sampleSnapshot,
        saveRevolutSnapshot: async () => {},
        saveRevolutValuation: async () => {},
      }),
    )

    assert.ok(
      html.includes('Totale investimenti'),
      'should render Totale investimenti summary card',
    )
    assert.ok(html.includes('Directa'), 'should render Directa account card')
    assert.ok(html.includes('Revolut'), 'should render Revolut account card')
    assert.ok(html.includes('Scenari a cinque anni'), 'should render five-year scenarios card')
    assert.ok(html.includes('Aggiorna dati'), 'should render Aggiorna dati trigger button')
    assert.ok(
      !html.includes('portfolio-import-drawer" class="portfolio-drawer"'),
      'drawer should be closed by default',
    )
    assert.ok(
      !html.includes('Importa rapporto investimenti'),
      'JSON import form should not be visible by default',
    )
    assert.ok(
      !html.includes('Importa CSV patrimoniale Directa'),
      'Directa CSV form should not be visible by default',
    )
    assert.ok(
      !html.includes('Estratto Trading CSV'),
      'Revolut CSV form should not be visible by default',
    )
  })

  test('Portafoglio without a report renders a single focused empty-state card with Aggiorna dati', () => {
    const html = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: false,
        save: async () => {},
      }),
    )

    assert.ok(html.includes('portfolio-empty-state'), 'should render focused empty state card')
    assert.ok(html.includes('Nessun rapporto salvato'), 'should explain empty state')
    assert.ok(html.includes('Aggiorna dati'), 'should include Aggiorna dati CTA')
    assert.ok(
      !html.includes('Importa rapporto investimenti'),
      'import forms stay inside closed drawer',
    )
  })

  test('RevolutValuation renders Scarica modello JSON when snapshot and report are available', () => {
    const html = renderToStaticMarkup(
      React.createElement(RevolutValuation, {
        embedded: true,
        snapshot: sampleSnapshot,
        report: sampleReport,
        save: async () => {},
      }),
    )

    assert.ok(html.includes('2. Valorizza posizioni'), 'should render step 2 heading')
    assert.ok(html.includes('Scarica modello JSON'), 'should render template download button')
    assert.ok(html.includes('Anteprima valorizzazione'), 'should render valuation submit button')
  })

  test('Directa and Revolut CSV file inputs bind disabled to busy || nativeStorage', () => {
    const portfolioSource = readFileSync('src/Portfolio.tsx', 'utf8')
    const revolutSource = readFileSync('src/RevolutInvestments.tsx', 'utf8')

    const directaMatch = portfolioSource.match(
      /name="directa"[\s\S]{0,220}disabled=\{busy \|\| nativeStorage\}/,
    )
    assert.ok(directaMatch, 'Directa CSV file input must be disabled when busy || nativeStorage')

    const accountMatch = revolutSource.match(
      /name="account"[\s\S]{0,220}disabled=\{busy \|\| nativeStorage\}/,
    )
    assert.ok(
      accountMatch,
      'Revolut account CSV file input must be disabled when busy || nativeStorage',
    )

    const pnlMatch = revolutSource.match(
      /name="pnl"[\s\S]{0,220}disabled=\{busy \|\| nativeStorage\}/,
    )
    assert.ok(pnlMatch, 'Revolut pnl CSV file input must be disabled when busy || nativeStorage')
  })
})
