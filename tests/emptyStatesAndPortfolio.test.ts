import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { Ledger } from '../src/ledgerVault.ts'
import type { Report } from '../src/portfolioReport.ts'

function buildForecastReport(): Report {
  return {
    config: {
      accounts: {
        directa: { initial_eur: 5_000, as_of: '2026-12-31', monthly_eur: 300 },
        revolut: { initial_eur: 2_200, as_of: '2026-12-31', weekly_eur: 50 },
      },
    },
    results: {
      esempio: {
        rates: { directa: 0.05, revolut: 0.045 },
        path: [
          { date: '2026-12-31', total_eur: 7_200, capital_without_returns_eur: 7_200 },
          { date: '2027-12-31', total_eur: 15_100, capital_without_returns_eur: 13_680 },
          { date: '2028-12-31', total_eur: 23_400, capital_without_returns_eur: 20_160 },
          { date: '2029-12-31', total_eur: 31_700, capital_without_returns_eur: 26_640 },
          { date: '2030-12-31', total_eur: 40_000, capital_without_returns_eur: 33_120 },
          { date: '2031-12-31', total_eur: 48_250, capital_without_returns_eur: 39_600 },
        ],
        final: { date: '2031-12-31', total_eur: 48_250, capital_without_returns_eur: 39_600 },
      },
    },
    audit: { snapshot_cash_difference_eur: null },
  }
}

describe('Empty states, Blocca archivio button, and labeled forecast chart', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { PrivateLedger } = await vite.ssrLoadModule('/src/PrivateLedger.tsx')
  const { Portfolio } = await vite.ssrLoadModule('/src/Portfolio.tsx')

  const emptyLedger: Ledger = { accounts: [], movements: [], spaces: [] }
  const emptyVault = { ledger: emptyLedger, save: async () => {} }

  test('empty Panoramica and Spese render Aggiungi un conto action button', () => {
    for (const page of ['Panoramica', 'Spese'] as const) {
      const html = renderToStaticMarkup(
        React.createElement(PrivateLedger, {
          page,
          vault: emptyVault,
          saving: false,
          onLock: () => {},
          onNavigate: () => {},
          onNotify: () => {},
          onCommit: async () => {},
          canUndo: false,
          canRedo: false,
          onUndo: async () => {},
          onRedo: async () => {},
          statusNotice: '',
          statusError: '',
          onDismissStatus: () => {},
        }),
      )
      assert.ok(
        html.includes('Aggiungi un conto'),
        `${page} should render Aggiungi un conto button`,
      )
      assert.ok(html.includes('Blocca archivio'), `${page} should render Blocca archivio button`)
    }
  })

  test('empty Previsioni renders Vai a Portafoglio CTA and Blocca archivio topbar button', () => {
    const previsioniHtml = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: true,
        report: undefined,
        save: async () => {},
        onNavigate: () => {},
        onLock: () => {},
        onNotify: () => {},
      }),
    )
    assert.ok(
      previsioniHtml.includes('Vai a Portafoglio'),
      'Previsioni should render Vai a Portafoglio CTA',
    )
    assert.ok(
      previsioniHtml.includes('Blocca archivio'),
      'Previsioni should render Blocca archivio button',
    )

    const portafoglioHtml = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: false,
        report: undefined,
        save: async () => {},
        onNavigate: () => {},
        onLock: () => {},
        onNotify: () => {},
      }),
    )
    assert.ok(
      portafoglioHtml.includes('Blocca archivio'),
      'Portafoglio should render Blocca archivio button',
    )
  })

  test('populated Previsioni renders Y-axis EUR ticks, X-axis year ticks, gridlines, polylines, and legend', () => {
    const html = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: true,
        report: buildForecastReport(),
        save: async () => {},
        onNavigate: () => {},
        onLock: () => {},
        onNotify: () => {},
      }),
    )
    assert.ok(html.includes('viewBox="0 0 800 280"'), 'Forecast SVG should use 800x280 viewBox')
    assert.ok(html.includes('<line '), 'Forecast SVG should render horizontal gridlines')
    assert.ok(html.includes('60.000'), 'Forecast SVG should render nice EUR Y-axis upper tick')
    assert.ok(
      html.includes('2026') && html.includes('2031'),
      'Forecast SVG should render X-axis year ticks',
    )
    assert.equal(
      (html.match(/<polyline /g) ?? []).length,
      2,
      'Forecast SVG should render both series polylines',
    )
    assert.ok(
      html.includes('Scenario Esempio'),
      'Forecast footer should include primary series legend',
    )
    assert.ok(
      html.includes('Capitale senza rendimento'),
      'Forecast footer should include zero-return legend',
    )
  })
})
