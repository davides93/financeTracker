import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CATEGORY_COLORS } from '../src/categoriesBudgets.ts'

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const WCAG_AA_NORMAL_TEXT = 4.5
const WCAG_AA_NON_TEXT_UI = 3.0

function parseHexColor(hex: string): [number, number, number] {
  const normalized = hex.trim().replace(/^#/, '')
  assert.match(normalized, /^[0-9a-fA-F]{6}$/, `Expected 6-digit hex color, got "${hex}"`)
  return [
    Number.parseInt(normalized.slice(0, 2), 16),
    Number.parseInt(normalized.slice(2, 4), 16),
    Number.parseInt(normalized.slice(4, 6), 16),
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexColor(hex).map((channel) => {
    const srgb = channel / 255
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex)
  const l2 = relativeLuminance(backgroundHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

function extractCssCustomProperty(css: string, propertyName: string): string {
  const pattern = new RegExp(`${propertyName}\\s*:\\s*(#[0-9a-fA-F]{6})\\s*;`)
  const match = css.match(pattern)
  assert.ok(match, `Could not find ${propertyName} hex declaration in CSS`)
  return match[1].toLowerCase()
}

function extractCssRuleBlock(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`)
  const match = css.match(pattern)
  assert.ok(match, `Could not find CSS rule for "${selector}"`)
  return match[1]
}

function extractDeclarationHex(ruleBlock: string, propertyName: string): string {
  const pattern = new RegExp(`(?:^|;)\\s*${propertyName}\\s*:\\s*(#[0-9a-fA-F]{6})\\b`)
  const match = ruleBlock.match(pattern)
  assert.ok(match, `Could not find ${propertyName} hex declaration in rule block: ${ruleBlock}`)
  return match[1].toLowerCase()
}

test('WCAG 2.2 contrast: --coral (.negative) meets AA across all light surfaces', () => {
  const appCss = readFileSync(resolve(REPO_ROOT, 'src/App.css'), 'utf8')
  const coral = extractCssCustomProperty(appCss, '--coral')
  const green = extractCssCustomProperty(appCss, '--green')
  const ink = extractCssCustomProperty(appCss, '--ink')

  assert.equal(coral, '#b33827')
  assert.equal(green, '#1e6a50')
  assert.equal(ink, '#1f2421')

  const lightSurfaces = [
    { name: 'white table/card', hex: '#ffffff' },
    { name: 'off-white movement row', hex: '#fffefe' },
    { name: 'warm pillar card', hex: '#fefdfb' },
    { name: 'paper canvas', hex: '#fcfbf7' },
    { name: 'stat tile', hex: '#faf9f5' },
    { name: 'selected green row', hex: '#eef6ef' },
  ]

  for (const surface of lightSurfaces) {
    const ratio = contrastRatio(coral, surface.hex)
    assert.ok(
      ratio >= WCAG_AA_NORMAL_TEXT,
      `Expected --coral (${coral}) on ${surface.name} (${surface.hex}) to be >= ${WCAG_AA_NORMAL_TEXT}:1, got ${ratio.toFixed(2)}:1`,
    )
    assert.ok(
      Number(ratio.toFixed(2)) >= 5.43,
      `Expected --coral (${coral}) on ${surface.name} (${surface.hex}) to be >= 5.43:1, got ${ratio.toFixed(2)}:1`,
    )
  }
})

test('WCAG 2.2 contrast: .csv-row-preamble td meets AA and uses italic styling', () => {
  const ledgerCss = readFileSync(resolve(REPO_ROOT, 'src/PrivateLedger.css'), 'utf8')
  const ruleBlock = extractCssRuleBlock(ledgerCss, '.csv-row-preamble td')
  const fg = extractDeclarationHex(ruleBlock, 'color')
  const bg = extractDeclarationHex(ruleBlock, 'background')
  const ratio = contrastRatio(fg, bg)

  assert.equal(fg, '#5a605d')
  assert.equal(bg, '#faf9f5')
  assert.match(
    ruleBlock,
    /font-style\s*:\s*italic\b/,
    'Expected .csv-row-preamble td to apply font-style: italic',
  )
  assert.ok(
    ratio >= WCAG_AA_NORMAL_TEXT,
    `Expected .csv-row-preamble td (${fg} on ${bg}) to be >= ${WCAG_AA_NORMAL_TEXT}:1, got ${ratio.toFixed(2)}:1`,
  )
})

test('WCAG 2.2 contrast: all eight CATEGORY_COLORS entries meet AA for badges and progress bars', () => {
  assert.equal(CATEGORY_COLORS.length, 8)
  const progressTrackBg = '#edeae2'

  for (const entry of CATEGORY_COLORS) {
    const badgeRatio = contrastRatio(entry.accent, entry.softBg)
    assert.ok(
      badgeRatio >= WCAG_AA_NORMAL_TEXT,
      `Expected CATEGORY_COLORS "${entry.token}" (${entry.accent} on ${entry.softBg}) to be >= ${WCAG_AA_NORMAL_TEXT}:1, got ${badgeRatio.toFixed(2)}:1`,
    )

    const progressRatio = contrastRatio(entry.accent, progressTrackBg)
    assert.ok(
      progressRatio >= WCAG_AA_NON_TEXT_UI,
      `Expected CATEGORY_COLORS "${entry.token}" progress bar (${entry.accent} on ${progressTrackBg}) to be >= ${WCAG_AA_NON_TEXT_UI}:1, got ${progressRatio.toFixed(2)}:1`,
    )
  }

  const sage = CATEGORY_COLORS.find((entry) => entry.token === 'sage')
  assert.ok(sage, 'Expected sage entry in CATEGORY_COLORS')
  assert.equal(sage.accent.toLowerCase(), '#446a52')
  assert.equal(sage.softBg.toLowerCase(), '#edf4ef')
  assert.ok(Number(contrastRatio(sage.accent, sage.softBg).toFixed(2)) >= 5.48)
  assert.ok(Number(contrastRatio(sage.accent, progressTrackBg).toFixed(2)) >= 5.09)
})
