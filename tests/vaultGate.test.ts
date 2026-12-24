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
  const [r, g, b] = hexToRgb(hex).map(channel => {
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

test('VaultGate associates passphrase input with visible 12-character hint via FormField aria-describedby in all states', () => {
  const source = readFileSync(new URL('../src/VaultGate.tsx', import.meta.url), 'utf8')
  const formFieldSource = readFileSync(new URL('../src/FormField.tsx', import.meta.url), 'utf8')

  const passphraseFieldMatch = source.match(/<FormField[\s\S]*?label="Passphrase"[\s\S]*?<\/FormField>/)
  assert.ok(passphraseFieldMatch, 'Expected Passphrase FormField block')
  const passphraseField = passphraseFieldMatch[0]

  assert.match(
    passphraseField,
    /hint="Almeno 12 caratteri\."/,
    'Passphrase length hint must render unconditionally in both new-vault and existing-vault states',
  )
  assert.doesNotMatch(
    passphraseField,
    /hint=\{!vaultExists/,
    'Passphrase length hint must not be gated by !vaultExists',
  )

  const inputMatch = passphraseField.match(/<input[\s\S]*?\/>/)
  assert.ok(inputMatch, 'Expected passphrase <input> inside FormField')
  const inputTag = inputMatch[0]
  assert.match(inputTag, /\{\.\.\.props\}/)
  assert.match(inputTag, /name="password"/)
  assert.match(inputTag, /minLength=\{12\}/)
  assert.match(inputTag, /\brequired\b/)

  assert.match(formFieldSource, /<label htmlFor=\{controlId\}[^>]*>\s*\{label\}\s*<\/label>/)
  assert.match(formFieldSource, /'aria-describedby': describedBy/)
  assert.match(formFieldSource, /<p id=\{hintId\} className="form-field-hint">\s*\{hint\}\s*<\/p>/)
})

test('VaultGate passphrase hint color meets WCAG 2.2 SC 1.4.3 (>= 4.5:1) on card and page backgrounds', () => {
  const css = readFileSync(new URL('../src/FormField.css', import.meta.url), 'utf8')
  const hintRule = css.match(/\.form-field-hint\s*\{[^}]*color:\s*(#[0-9a-fA-F]{6})/)
  assert.ok(hintRule, 'Expected .form-field-hint rule with 6-digit hex color')

  const hintColor = hintRule[1]
  const onCardWhite = contrastRatio(hintColor, '#ffffff')
  const onPaper = contrastRatio(hintColor, '#fcfbf7')

  assert.ok(onCardWhite >= 4.5, `Expected contrast on #ffffff >= 4.5:1, got ${onCardWhite.toFixed(2)}:1`)
  assert.ok(onPaper >= 4.5, `Expected contrast on #fcfbf7 >= 4.5:1, got ${onPaper.toFixed(2)}:1`)
})
