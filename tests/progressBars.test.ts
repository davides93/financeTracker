import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { CATEGORY_COLORS } from '../src/categoriesBudgets.ts'
import {
  clampProgressPct,
  formatAllocationAriaLabel,
  formatAllocationPct,
  formatBudgetValueText,
} from '../src/progressBarFormat.ts'
import type { AllocationSegment } from '../src/progressBarFormat.ts'

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  assert.equal(clean.length, 6, `Expected 6-digit hex color, got ${hex}`)
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const [lighter, darker] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (lighter + 0.05) / (darker + 0.05)
}

function readCssToken(css: string, tokenName: string): string {
  const match = css.match(new RegExp(`${tokenName}:\\s*(#[0-9a-fA-F]{6})`))
  assert.ok(match, `Expected CSS token ${tokenName} with 6-digit hex color`)
  return match[1]
}

test('formatAllocationAriaLabel handles single-segment allocation', () => {
  const segments: AllocationSegment[] = [
    {
      id: 'bank',
      label: 'Liquidità conti',
      pct: 0,
      formattedAmount: '0,00 €',
      color: 'var(--bar-seg-bank)',
    },
    {
      id: 'investments',
      label: 'Investimenti',
      pct: 100,
      formattedAmount: '10.050,00 €',
      color: 'var(--bar-seg-investments)',
    },
    {
      id: 'shared',
      label: 'Spazi condivisi',
      pct: 0,
      formattedAmount: '0,00 €',
      color: 'var(--bar-seg-shared)',
    },
  ]
  assert.equal(
    formatAllocationAriaLabel(segments),
    'Ripartizione patrimonio: Investimenti 100% (10.050,00 €)',
  )
})

test('formatAllocationAriaLabel handles multi-segment allocation and omits zero segments', () => {
  const segments: AllocationSegment[] = [
    {
      id: 'bank',
      label: 'Liquidità conti',
      pct: 35,
      formattedAmount: '3.517,50 €',
      color: 'var(--bar-seg-bank)',
    },
    {
      id: 'investments',
      label: 'Investimenti',
      pct: 55,
      formattedAmount: '5.527,50 €',
      color: 'var(--bar-seg-investments)',
    },
    {
      id: 'shared',
      label: 'Spazi condivisi',
      pct: 10,
      formattedAmount: '+1.005,00 €',
      color: 'var(--bar-seg-shared)',
    },
  ]
  assert.equal(
    formatAllocationAriaLabel(segments),
    'Ripartizione patrimonio: Liquidità conti 35% (3.517,50 €), Investimenti 55% (5.527,50 €), Spazi condivisi 10% (+1.005,00 €)',
  )

  const twoSegments: AllocationSegment[] = [
    {
      id: 'bank',
      label: 'Liquidità conti',
      pct: 99.6,
      formattedAmount: '9.960,00 €',
      color: 'var(--bar-seg-bank)',
    },
    {
      id: 'investments',
      label: 'Investimenti',
      pct: 0,
      formattedAmount: '0,00 €',
      color: 'var(--bar-seg-investments)',
    },
    {
      id: 'shared',
      label: 'Spazi condivisi',
      pct: 0.4,
      formattedAmount: '+40,00 €',
      color: 'var(--bar-seg-shared)',
    },
  ]
  assert.equal(
    formatAllocationAriaLabel(twoSegments),
    'Ripartizione patrimonio: Liquidità conti 100% (9.960,00 €), Spazi condivisi <1% (+40,00 €)',
  )
})

test('formatAllocationAriaLabel handles empty and all-zero allocation states', () => {
  assert.equal(formatAllocationAriaLabel([]), 'Ripartizione patrimonio: nessun saldo positivo')
  const zeroSegments: AllocationSegment[] = [
    {
      id: 'bank',
      label: 'Liquidità conti',
      pct: 0,
      formattedAmount: '0,00 €',
      color: 'var(--bar-seg-bank)',
    },
    {
      id: 'investments',
      label: 'Investimenti',
      pct: 0,
      formattedAmount: '0,00 €',
      color: 'var(--bar-seg-investments)',
    },
    {
      id: 'shared',
      label: 'Spazi condivisi',
      pct: 0,
      formattedAmount: '0,00 €',
      color: 'var(--bar-seg-shared)',
    },
  ]
  assert.equal(
    formatAllocationAriaLabel(zeroSegments),
    'Ripartizione patrimonio: nessun saldo positivo',
  )
})

test('formatAllocationPct, clampProgressPct, and formatBudgetValueText handle edge cases', () => {
  assert.equal(formatAllocationPct(0), '0%')
  assert.equal(formatAllocationPct(-5), '0%')
  assert.equal(formatAllocationPct(0.4), '<1%')
  assert.equal(formatAllocationPct(34.6), '35%')

  assert.equal(clampProgressPct(-10), 0)
  assert.equal(clampProgressPct(62.4), 62)
  assert.equal(clampProgressPct(135), 100)
  assert.equal(clampProgressPct(Number.NaN), 0)

  assert.equal(formatBudgetValueText(62, false), undefined)
  assert.equal(formatBudgetValueText(100, true), '100% (budget superato)')
  assert.equal(formatBudgetValueText(125, true), '100% (budget superato)')
})

test('ProgressBars.css tokens meet WCAG 2.2 SC 1.4.11 non-text contrast ratios', () => {
  const css = readFileSync(new URL('../src/ProgressBars.css', import.meta.url), 'utf8')
  const trackBg = readCssToken(css, '--bar-track-bg')
  const trackBorder = readCssToken(css, '--bar-track-border')
  const segBank = readCssToken(css, '--bar-seg-bank')
  const segInvestments = readCssToken(css, '--bar-seg-investments')
  const segShared = readCssToken(css, '--bar-seg-shared')
  const segLiabilities = readCssToken(css, '--bar-seg-liabilities')

  assert.equal(trackBg.toLowerCase(), '#edeae2')
  assert.equal(trackBorder.toLowerCase(), '#858176')
  assert.equal(segBank.toLowerCase(), '#1e3a2f')
  assert.equal(segInvestments.toLowerCase(), '#3d7356')
  assert.equal(segShared.toLowerCase(), '#8c6220')

  // Track border >= 3:1 against white table cells (#ffffff), .panel (#fefdfb), and track fill (#edeae2)
  assert.ok(contrastRatio(trackBorder, '#ffffff') >= 3.0)
  assert.ok(contrastRatio(trackBorder, '#fefdfb') >= 3.0)
  assert.ok(contrastRatio(trackBorder, trackBg) >= 3.0)

  // All net-worth segments >= 4.50:1 against track fill (#edeae2) and >= 5.32:1 against .panel (#fefdfb)
  for (const [name, hex] of [
    ['bank', segBank],
    ['investments', segInvestments],
    ['shared', segShared],
    ['liabilities', segLiabilities],
  ] as const) {
    const vsTrack = contrastRatio(hex, trackBg)
    const vsPanel = contrastRatio(hex, '#fefdfb')
    assert.ok(
      Number(vsTrack.toFixed(2)) >= 4.5,
      `Expected ${name} vs ${trackBg} >= 4.50:1, got ${vsTrack.toFixed(2)}:1`,
    )
    assert.ok(vsPanel >= 5.3, `Expected ${name} vs #fefdfb >= 5.3:1, got ${vsPanel.toFixed(2)}:1`)
  }

  // Existing CATEGORY_COLORS and overspent #b33827 remain >= 4.0:1 against track fill
  for (const meta of CATEGORY_COLORS) {
    const ratio = contrastRatio(meta.accent, trackBg)
    assert.ok(
      ratio >= 4.0,
      `Expected ${meta.token} (${meta.accent}) vs ${trackBg} >= 4.0:1, got ${ratio.toFixed(2)}:1`,
    )
  }
  assert.ok(contrastRatio('#b33827', trackBg) >= 4.0)

  // Forced-colors media query preserves track boundaries and fills
  assert.match(css, /@media\s*\(forced-colors:\s*active\)/)
  assert.match(css, /border-color:\s*CanvasText/)
  assert.match(css, /background:\s*Highlight/)
})

test('PrivateLedger and CategoriesBudgetsSection use shared progress bar components without duplicated track styles', () => {
  const privateLedgerTsx = readFileSync(
    new URL('../src/PrivateLedger.tsx', import.meta.url),
    'utf8',
  )
  const privateLedgerCss = readFileSync(
    new URL('../src/PrivateLedger.css', import.meta.url),
    'utf8',
  )
  const budgetSectionTsx = readFileSync(
    new URL('../src/CategoriesBudgetsSection.tsx', import.meta.url),
    'utf8',
  )
  const progressBarsTsx = readFileSync(new URL('../src/ProgressBars.tsx', import.meta.url), 'utf8')

  // PrivateLedger uses <AllocationBar>, displays swatches + percentages, and does not rely on child title attributes
  assert.match(privateLedgerTsx, /<AllocationBar\b/)
  assert.match(privateLedgerTsx, /net-worth-swatch-bank/)
  assert.match(privateLedgerTsx, /net-worth-swatch-investments/)
  assert.match(privateLedgerTsx, /net-worth-swatch-shared/)
  assert.match(privateLedgerTsx, /net-worth-swatch-liabilities/)
  assert.match(privateLedgerTsx, /formatAllocationPct\(netWorth\.allocation\.bankPct\)/)
  assert.match(privateLedgerTsx, /formatAllocationPct\(netWorth\.allocation\.investmentsPct\)/)
  assert.match(privateLedgerTsx, /formatAllocationPct\(netWorth\.allocation\.sharedPct\)/)
  assert.doesNotMatch(progressBarsTsx, /\btitle=/)

  // CategoriesBudgetsSection uses <BudgetProgressBar>
  assert.match(budgetSectionTsx, /<BudgetProgressBar\b/)
  assert.doesNotMatch(budgetSectionTsx, /className="budget-progress-track"/)

  // PrivateLedger.css no longer duplicates track/fill styles owned by ProgressBars.css
  assert.doesNotMatch(privateLedgerCss, /\.budget-progress-track\b/)
  assert.doesNotMatch(privateLedgerCss, /\.net-worth-segment\b/)
})
