import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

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
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const [lighter, darker] = l1 >= l2 ? [l1, l2] : [l2, l1]
  return (lighter + 0.05) / (darker + 0.05)
}

test('VaultGate associates passphrase input with visible 12-character hint via aria-describedby in all states', () => {
  const source = readFileSync(new URL('../src/VaultGate.tsx', import.meta.url), 'utf8')

  assert.match(source, /<label htmlFor="vault-passphrase">Passphrase<\/label>/)

  const inputMatch = source.match(/<input[\s\S]*?id="vault-passphrase"[\s\S]*?\/>/)
  assert.ok(inputMatch, 'Expected input with id="vault-passphrase"')
  const inputTag = inputMatch[0]
  assert.match(inputTag, /name="password"/)
  assert.match(inputTag, /minLength=\{12\}/)
  assert.match(inputTag, /\brequired\b/)
  assert.match(inputTag, /aria-describedby="vault-passphrase-hint"/)

  assert.match(
    source,
    /<p id="vault-passphrase-hint" className="vault-field-hint">\s*Almeno 12 caratteri\.\s*<\/p>/,
    'Expected visible hint element with id="vault-passphrase-hint"',
  )
  assert.doesNotMatch(
    source,
    /!vaultExists\s*&&\s*<p[^>]*id="vault-passphrase-hint"/,
    'Passphrase length hint must render in both new-vault and existing-vault states',
  )
})

test('VaultGate passphrase hint color meets WCAG 2.2 SC 1.4.3 (>= 4.5:1) on card and page backgrounds', () => {
  const css = readFileSync(new URL('../src/PrivateLedger.css', import.meta.url), 'utf8')
  const hintRule = css.match(/\.vault-field-hint\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6})/)
  assert.ok(hintRule, 'Expected .vault-field-hint rule with 6-digit hex color')

  const hintColor = hintRule[1]
  const onCardWhite = contrastRatio(hintColor, '#ffffff')
  const onPaper = contrastRatio(hintColor, '#fcfbf7')

  assert.ok(
    onCardWhite >= 4.5,
    `Expected contrast on #ffffff >= 4.5:1, got ${onCardWhite.toFixed(2)}:1`,
  )
  assert.ok(onPaper >= 4.5, `Expected contrast on #fcfbf7 >= 4.5:1, got ${onPaper.toFixed(2)}:1`)
})
