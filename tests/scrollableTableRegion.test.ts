import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { MonthlyCategoryBreakdown } from '../src/categoriesBudgets.ts'
import type { CsvRowError } from '../src/historyImport.ts'
import type { Ledger } from '../src/ledgerVault.ts'

describe('ScrollableTableRegion accessibility and table integration', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { ScrollableTableRegion } = await vite.ssrLoadModule('/src/ScrollableTableRegion.tsx')
  const { MonthlyBudgetPanel, CategoryManagementPanel } = await vite.ssrLoadModule(
    '/src/CategoriesBudgetsSection.tsx',
  )
  const { CsvDiagnostics } = await vite.ssrLoadModule('/src/CsvImportWizard.tsx')

  test('ScrollableTableRegion renders focusable region with aria-label and optional className', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ScrollableTableRegion,
        { 'aria-label': 'Tabella di prova', className: 'extra-scroll' },
        React.createElement('table', null),
      ),
    )

    assert.ok(html.includes('class="csv-table-scroll extra-scroll"'))
    assert.ok(html.includes('role="region"'))
    assert.ok(html.includes('tabindex="0"'))
    assert.ok(html.includes('aria-label="Tabella di prova"'))
  })

  test('ScrollableTableRegion supports aria-labelledby', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        ScrollableTableRegion,
        { 'aria-labelledby': 'budget-heading' },
        React.createElement('table', null),
      ),
    )

    assert.ok(html.includes('class="csv-table-scroll"'))
    assert.ok(html.includes('role="region"'))
    assert.ok(html.includes('tabindex="0"'))
    assert.ok(html.includes('aria-labelledby="budget-heading"'))
  })

  test('MonthlyBudgetPanel wraps its read-only budget table in a focusable named region with scope="col" headers', () => {
    const breakdown: MonthlyCategoryBreakdown = {
      month: '2026-12',
      rows: [
        {
          category: { id: 'cat-1', name: 'Spesa alimentare', color: 'forest' },
          hasBudget: true,
          budgetedCents: 45000,
          rolloverEnabled: true,
          rolloverCents: 2000,
          availableCents: 47000,
          spentCents: 33800,
          remainingCents: 13200,
        },
      ],
      uncategorizedSpentCents: 0,
      totalBudgetedCents: 45000,
      totalRolloverCents: 2000,
      totalAvailableCents: 47000,
      totalSpentCents: 33800,
      totalRemainingCents: 13200,
      unpricedCurrencies: [],
    }

    const html = renderToStaticMarkup(
      React.createElement(MonthlyBudgetPanel, {
        breakdown,
        selectedMonth: '2026-12',
        onChangeMonth: () => {},
      }),
    )

    assert.ok(
      html.includes(
        '<div class="csv-table-scroll" role="region" tabindex="0" aria-label="Tabella budget mensile per categoria">',
      ),
      'MonthlyBudgetPanel must wrap its table in ScrollableTableRegion',
    )
    for (const header of ['Categoria', 'Avanzamento']) {
      assert.ok(html.includes(`<th scope="col">${header}</th>`), `Missing scope="col" on ${header}`)
    }
    for (const numHeader of ['Budget', 'Riporto', 'Speso', 'Residuo']) {
      assert.ok(
        html.includes(`<th scope="col" class="num">${numHeader}</th>`),
        `Missing scope="col" on ${numHeader}`,
      )
    }
  })

  test('CategoryManagementPanel wraps categories and payee rules tables in focusable named regions with scope="col"', () => {
    const ledger: Ledger = {
      accounts: [{ id: 'acc-1', name: 'Conto principale', provider: 'Banca', opening: 100000 }],
      movements: [],
      spaces: [],
      categories: [{ id: 'cat-1', name: 'Spesa alimentare', color: 'forest' }],
      budgets: [
        { categoryId: 'cat-1', monthlyLimitCents: 45000, rollover: true, startMonth: '2026-01' },
      ],
      payeeRules: [{ id: 'rule-1', keyword: 'Esselunga', categoryId: 'cat-1' }],
    }

    const html = renderToStaticMarkup(
      React.createElement(CategoryManagementPanel, {
        ledger,
        activeMonth: '2026-12',
        busy: false,
        onUpdateLedger: async () => {},
      }),
    )

    assert.ok(
      html.includes(
        '<div class="csv-table-scroll" role="region" tabindex="0" aria-label="Tabella categorie e budget mensili">',
      ),
      'Categories table must use ScrollableTableRegion',
    )
    assert.ok(
      html.includes(
        '<div class="csv-table-scroll" role="region" tabindex="0" aria-label="Tabella regole automatiche per parola chiave">',
      ),
      'Payee rules table must use ScrollableTableRegion',
    )
    assert.ok(html.includes('<th scope="col" class="num">Budget mensile</th>'))
    for (const header of ['Priorità', 'Parola chiave', 'Categoria', 'Azioni']) {
      assert.ok(html.includes(`<th scope="col">${header}</th>`), `Missing scope="col" on ${header}`)
    }
  })

  test('CsvDiagnostics wraps skipped-row table in a focusable named region with scope="col"', () => {
    const errors: CsvRowError[] = [
      {
        rowNumber: 3,
        column: 'Valuta',
        kind: 'non_eur',
        rawValue: 'USD',
        reason: 'Valuta non EUR (USD): il ledger registra solo movimenti in EUR.',
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: true,
        onToggle: () => {},
      }),
    )

    assert.ok(
      html.includes(
        '<div class="csv-table-scroll" role="region" tabindex="0" aria-label="Tabella diagnostica righe saltate">',
      ),
      'CsvDiagnostics must wrap its table in ScrollableTableRegion',
    )
  })

  test('all six table wrappers use ScrollableTableRegion and PrivateLedger.css styles .csv-table-scroll:focus-visible', () => {
    const categoriesSrc = readFileSync(
      new URL('../src/CategoriesBudgetsSection.tsx', import.meta.url),
      'utf8',
    )
    const wizardSrc = readFileSync(new URL('../src/CsvImportWizard.tsx', import.meta.url), 'utf8')
    const cssSrc = readFileSync(new URL('../src/PrivateLedger.css', import.meta.url), 'utf8')

    assert.equal(categoriesSrc.includes('className="csv-table-scroll"'), false)
    assert.equal(wizardSrc.includes('className="csv-table-scroll"'), false)
    assert.equal((categoriesSrc.match(/<ScrollableTableRegion\b/g) ?? []).length, 3)
    assert.equal((wizardSrc.match(/<ScrollableTableRegion\b/g) ?? []).length, 3)

    assert.ok(
      cssSrc.includes('.csv-table-scroll:focus-visible'),
      'PrivateLedger.css must style .csv-table-scroll:focus-visible',
    )
    assert.ok(
      cssSrc.includes('var(--focus-ring-color'),
      'Focus ring must use --focus-ring-color token',
    )
    assert.ok(
      cssSrc.includes('var(--focus-ring-width'),
      'Focus ring must use --focus-ring-width token',
    )
    assert.ok(
      cssSrc.includes('var(--focus-ring-offset'),
      'Focus ring must use --focus-ring-offset token',
    )
    assert.ok(
      cssSrc.includes('var(--focus-halo-color'),
      'Focus ring must use --focus-halo-color token',
    )
  })
})
