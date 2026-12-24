import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { confirmImportRollback, describeImportRollbacks } from '../src/historyImport.ts'
import { portfolioTotalCents } from '../src/portfolioReport.ts'
import type { Report } from '../src/portfolioReport.ts'
import type { Ledger } from '../src/ledgerVault.ts'

function makeReport(directaEur: number, revolutEur: number): Report {
  const total = directaEur + revolutEur
  return {
    config: {
      accounts: {
        directa: { initial_eur: directaEur, as_of: '2026-03-01', monthly_eur: 250 },
        revolut: { initial_eur: revolutEur, as_of: '2026-03-01', weekly_eur: 50 },
      },
    },
    results: {
      esempio: {
        rates: { directa: 0.05, revolut: 0.04 },
        path: [
          { date: '2026-03-01', total_eur: total, capital_without_returns_eur: total },
          {
            date: '2031-03-01',
            total_eur: total + 20_000,
            capital_without_returns_eur: total + 15_000,
          },
        ],
        final: {
          date: '2031-03-01',
          total_eur: total + 20_000,
          capital_without_returns_eur: total + 15_000,
        },
      },
    },
    audit: { snapshot_cash_difference_eur: null },
  }
}

test('portfolioTotalCents sums account values in integer cents without float drift', () => {
  const report = makeReport(12_345.67, 890.12)
  assert.equal(portfolioTotalCents(report), 1_323_579)
})

describe('DestructiveConfirm and accessible confirmation markup', async () => {
  const vite = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { DestructiveConfirm } = await vite.ssrLoadModule('/src/DestructiveConfirm.tsx')
  const { PrivateLedger } = await vite.ssrLoadModule('/src/PrivateLedger.tsx')
  const { Portfolio } = await vite.ssrLoadModule('/src/Portfolio.tsx')

  test('DestructiveConfirm renders accessible region, labels, and action buttons', () => {
    const html = renderToStaticMarkup(
      React.createElement(DestructiveConfirm, {
        title: 'Confermare l’annullamento di estratto-dicembre.csv?',
        description: React.createElement('p', null, 'Verranno rimossi 2 movimenti.'),
        confirmLabel: 'Conferma annullamento',
        cancelLabel: 'Mantieni importazione',
        onConfirm: () => {},
        onCancel: () => {},
      }),
    )

    assert.match(html, /role="region"/)
    assert.match(html, /aria-labelledby="/)
    assert.match(html, /aria-describedby="/)
    assert.match(html, /tabindex="-1"/)
    assert.match(html, /Confermare l’annullamento di estratto-dicembre\.csv\?/)
    assert.match(html, /Verranno rimossi 2 movimenti\./)
    assert.match(html, /class="connect destructive-confirm-submit"/)
    assert.match(html, /class="quiet-button destructive-confirm-cancel"/)
    assert.match(html, />Conferma annullamento</)
    assert.match(html, />Mantieni importazione</)
  })

  test('PrivateLedger Conti renders unique batch-labeled rollback buttons and updated helper text', () => {
    const ledger: Ledger = {
      accounts: [{ id: 'acc-1', name: 'Conto Principale', provider: 'ING', opening: 100_000 }],
      movements: [
        {
          id: 'm1',
          account: 'acc-1',
          date: '2026-12-01',
          label: 'Stipendio',
          cents: 240_000,
          kind: 'income',
          importBatchId: 'b-dec',
        },
        {
          id: 'm2',
          account: 'acc-1',
          date: '2026-12-02',
          label: 'Spesa',
          cents: -2_490,
          kind: 'expense',
          importBatchId: 'b-dec',
        },
      ],
      spaces: [],
      importBatches: [
        {
          id: 'b-dec',
          account: 'acc-1',
          importedAt: '2026-12-18T22:20:00Z',
          fileName: 'estratto-dicembre.csv',
          rowCount: 2,
          netCents: 237_510,
        },
        {
          id: 'b-nov',
          account: 'acc-1',
          importedAt: '2026-11-18T22:20:00Z',
          fileName: 'estratto-novembre.csv',
          rowCount: 2,
          netCents: -12_760,
        },
      ],
    }

    const html = renderToStaticMarkup(
      React.createElement(PrivateLedger, {
        page: 'Conti',
        vault: { ledger, save: async () => {} },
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
      }),
    )

    assert.match(html, /aria-label="Annulla importazione estratto-dicembre\.csv"/)
    assert.match(html, /aria-label="Annulla importazione estratto-novembre\.csv"/)
    assert.doesNotMatch(html, /in un clic/)
    assert.match(
      html,
      /Prima di annullare un batch puoi verificare i movimenti e la variazione di saldo/,
    )
    assert.match(html, /role="status"/)
  })

  test('Portfolio renders polite status region and replacement verification helper copy', () => {
    const html = renderToStaticMarkup(
      React.createElement(Portfolio, {
        showForecast: false,
        report: makeReport(10_000, 2_000),
        save: async () => {},
      }),
    )

    assert.match(html, /role="status"/)
    // The import form lives in the drawer, which is closed on first render.
    const source = readFileSync(new URL('../src/Portfolio.tsx', import.meta.url), 'utf8')
    assert.match(source, /potrai\s+verificare\s+il\s+nuovo\s+totale\s+prima\s+di\s+sostituirlo/)
    assert.match(source, /<DestructiveConfirm\s+focusKey=\{pendingReplace\.requestId\}/)
  })
})

test('rollback uses the live movements and rejects a previously reviewed snapshot after edits', () => {
  const ledger: Ledger = {
    accounts: [],
    spaces: [],
    importBatches: [
      {
        id: 'b',
        account: 'original',
        importedAt: '',
        fileName: 'estratto.csv',
        rowCount: 9,
        netCents: 90_000,
      },
    ],
    movements: [
      {
        id: 'm1',
        account: 'original',
        date: '2026-12-01',
        label: 'Acquisto',
        cents: -500,
        kind: 'expense',
        importBatchId: 'b',
      },
      {
        id: 'm2',
        account: 'reassigned',
        date: '2026-12-02',
        label: 'Bonifico',
        cents: 250,
        kind: 'income',
        importBatchId: 'b',
      },
      {
        id: 'manual',
        account: 'original',
        date: '2026-12-03',
        label: 'Manuale',
        cents: -50,
        kind: 'expense',
      },
    ],
  }
  const reviewed = describeImportRollbacks(ledger).get('b')!
  assert.equal(reviewed.count, 2)
  assert.deepEqual(
    [...reviewed.centsByAccount],
    [
      ['original', 500],
      ['reassigned', -250],
    ],
  )
  const edited = {
    ...ledger,
    movements: [{ ...ledger.movements[0], cents: -900 }, ledger.movements[2]],
  }
  assert.throws(
    () => confirmImportRollback(edited, 'b', reviewed.key),
    /movimenti dell’importazione sono cambiati/,
  )
  const current = describeImportRollbacks(edited).get('b')!
  assert.equal(current.count, 1)
  assert.deepEqual([...current.centsByAccount], [['original', 900]])
  const result = confirmImportRollback(edited, 'b', current.key)
  assert.deepEqual(
    result.movements.map((m) => m.id),
    ['manual'],
  )
  assert.deepEqual(result.importBatches, [])
})
