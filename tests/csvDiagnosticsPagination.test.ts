import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import type { CsvRowError } from '../src/historyImport.ts'
import { DEFAULT_PAGE_SIZE } from '../src/pagination.ts'

const FIXTURE_SIZE = 10_000

function buildCsvErrors(count: number): CsvRowError[] {
  const errors: CsvRowError[] = []
  for (let i = 0; i < count; i++) {
    const isNonEur = i % 5 !== 0
    errors.push({
      rowNumber: i + 2,
      column: isNonEur ? 'Valuta' : 'Importo',
      kind: isNonEur ? 'non_eur' : 'malformed',
      rawValue: isNonEur ? 'USD' : 'N/A',
      reason: isNonEur
        ? 'Valuta non EUR (USD): il ledger registra solo movimenti in EUR.'
        : 'Importo non valido o non numerico.',
    })
  }
  return errors
}

function countBodyRows(html: string): number {
  const tbodyMatch = html.match(/<tbody>([\s\S]*?)<\/tbody>/)
  if (!tbodyMatch) return 0
  return (tbodyMatch[1].match(/<tr[\s>]/g) ?? []).length
}

function countAllRows(html: string): number {
  return (html.match(/<tr[\s>]/g) ?? []).length
}

describe('CSV diagnostics lazy mounting and incremental pagination', async () => {
  const vite = await createServer({
    root: process.cwd(),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  })

  after(async () => {
    await vite.close()
  })

  const { CsvDiagnostics } = await vite.ssrLoadModule('/src/CsvImportWizard.tsx')
  const errors = buildCsvErrors(FIXTURE_SIZE)

  test('collapsed CsvDiagnostics mounts 0 table and <tr> nodes while keeping full error count in summary', () => {
    const html = renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: false,
        onToggle: () => {},
      }),
    )

    assert.equal(countAllRows(html), 0, 'Collapsed diagnostics must mount 0 <tr> elements')
    assert.equal(html.includes('<table'), false, 'Collapsed diagnostics must not mount a <table>')
    assert.ok(
      html.includes(`Mostra diagnostica righe saltate (${FIXTURE_SIZE})`),
      'Summary must show total error count',
    )
    assert.equal(
      html.includes('Mostra altri'),
      false,
      'Collapsed diagnostics must not render Mostra altri',
    )
  })

  test('expanded CsvDiagnostics bounds initial render to DEFAULT_PAGE_SIZE (100) rows with count summary and Mostra altri', () => {
    const html = renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: true,
        onToggle: () => {},
      }),
    )

    assert.equal(
      countBodyRows(html),
      DEFAULT_PAGE_SIZE,
      'Expanded diagnostics should mount 100 data <tr> rows initially',
    )
    assert.ok(
      html.includes(`Mostrate ${DEFAULT_PAGE_SIZE} di ${FIXTURE_SIZE} righe con errori`),
      'Expanded diagnostics should display shown vs total error row count',
    )
    assert.ok(
      html.includes('Mostra altri'),
      'Expanded diagnostics should render Mostra altri when remaining > 0',
    )
    for (const heading of ['Riga', 'Colonna', 'Tipo', 'Valore', 'Motivo']) {
      assert.ok(
        html.includes(`<th scope="col">${heading}</th>`),
        `Expanded diagnostics must preserve column header ${heading}`,
      )
    }
  })

  test('expanded CsvDiagnostics hides Mostra altri when all errors fit within one page', () => {
    const smallErrors = buildCsvErrors(25)
    const html = renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors: smallErrors,
        resetKey: smallErrors,
        open: true,
        onToggle: () => {},
      }),
    )

    assert.equal(countBodyRows(html), 25)
    assert.ok(html.includes('Mostrate 25 di 25 righe con errori'))
    assert.equal(
      html.includes('Mostra altri'),
      false,
      'Mostra altri must be hidden when remaining === 0',
    )
  })

  test('benchmark verifies >=98% DOM row reduction and faster render vs unbounded 10,000-error table', () => {
    const renderUnboundedBaseline = () =>
      renderToStaticMarkup(
        React.createElement(
          'details',
          { className: 'csv-diagnostics' },
          React.createElement(
            'summary',
            null,
            `Mostra diagnostica righe saltate (${errors.length})`,
          ),
          React.createElement(
            'div',
            { className: 'csv-table-scroll' },
            React.createElement(
              'table',
              { className: 'csv-table' },
              React.createElement(
                'thead',
                null,
                React.createElement(
                  'tr',
                  null,
                  React.createElement('th', null, 'Riga'),
                  React.createElement('th', null, 'Colonna'),
                  React.createElement('th', null, 'Tipo'),
                  React.createElement('th', null, 'Valore'),
                  React.createElement('th', null, 'Motivo'),
                ),
              ),
              React.createElement(
                'tbody',
                null,
                errors.map((err, i) =>
                  React.createElement(
                    'tr',
                    { key: `${err.rowNumber}-${err.column}-${i}` },
                    React.createElement('td', null, `Riga ${err.rowNumber}`),
                    React.createElement(
                      'td',
                      null,
                      React.createElement('strong', null, err.column),
                    ),
                    React.createElement(
                      'td',
                      null,
                      React.createElement(
                        'span',
                        { className: err.kind === 'non_eur' ? 'csv-badge-warn' : 'csv-badge-err' },
                        err.kind === 'non_eur' ? 'Non EUR' : 'Non valida',
                      ),
                    ),
                    React.createElement(
                      'td',
                      null,
                      React.createElement('code', null, err.rawValue || '—'),
                    ),
                    React.createElement('td', null, err.reason),
                  ),
                ),
              ),
            ),
          ),
        ),
      )

    // Warm up JIT before timing
    renderUnboundedBaseline()
    renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: false,
        onToggle: () => {},
      }),
    )
    renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: true,
        onToggle: () => {},
      }),
    )

    const baselineStart = performance.now()
    const baselineHtml = renderUnboundedBaseline()
    const baselineMs = performance.now() - baselineStart
    const baselineRows = countBodyRows(baselineHtml)

    const collapsedStart = performance.now()
    const collapsedHtml = renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: false,
        onToggle: () => {},
      }),
    )
    const collapsedMs = performance.now() - collapsedStart
    const collapsedRows = countBodyRows(collapsedHtml)

    const expandedStart = performance.now()
    const expandedHtml = renderToStaticMarkup(
      React.createElement(CsvDiagnostics, {
        errors,
        resetKey: errors,
        open: true,
        onToggle: () => {},
      }),
    )
    const expandedMs = performance.now() - expandedStart
    const expandedRows = countBodyRows(expandedHtml)

    const collapsedReductionPct = ((baselineRows - collapsedRows) / baselineRows) * 100
    const expandedReductionPct = ((baselineRows - expandedRows) / baselineRows) * 100

    assert.equal(baselineRows, FIXTURE_SIZE)
    assert.equal(collapsedRows, 0)
    assert.equal(expandedRows, DEFAULT_PAGE_SIZE)
    assert.ok(
      collapsedReductionPct >= 98,
      `Expected >= 98% collapsed row reduction, got ${collapsedReductionPct.toFixed(2)}%`,
    )
    assert.ok(
      expandedReductionPct >= 98,
      `Expected >= 98% expanded row reduction, got ${expandedReductionPct.toFixed(2)}%`,
    )
    assert.ok(
      collapsedMs < baselineMs,
      `Expected collapsed render (${collapsedMs.toFixed(2)}ms) to be faster than unbounded baseline (${baselineMs.toFixed(2)}ms)`,
    )
    assert.ok(
      expandedMs < baselineMs,
      `Expected expanded paginated render (${expandedMs.toFixed(2)}ms) to be faster than unbounded baseline (${baselineMs.toFixed(2)}ms)`,
    )
  })

  test('CsvImportWizard wires CsvDiagnostics with onToggle gating and incremental pagination', () => {
    const source = readFileSync(new URL('../src/CsvImportWizard.tsx', import.meta.url), 'utf8')
    assert.equal(
      source.includes('preview.errors.map'),
      false,
      'CsvImportWizard must not unconditionally map over all preview.errors',
    )
    assert.ok(
      source.includes('useIncrementalPagination'),
      'CsvImportWizard must use useIncrementalPagination',
    )
    assert.ok(source.includes('paginateItems'), 'CsvImportWizard must use paginateItems')
    assert.ok(
      source.includes('onToggle='),
      'CsvImportWizard diagnostics disclosure must gate rendering via onToggle',
    )
    assert.ok(
      source.includes('<CsvDiagnostics'),
      'CsvImportWizard Step 3 must render CsvDiagnostics',
    )
  })
})
