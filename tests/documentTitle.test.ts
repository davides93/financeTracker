import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatDocumentTitle } from '../src/documentTitle.ts'

const ALL_VIEWS = [
  'Panoramica',
  'Conti',
  'Spese',
  'Portafoglio',
  'Condivisi',
  'Previsioni',
  'Profilo',
]

test('formats all 7 views when the vault is unlocked', () => {
  for (const view of ALL_VIEWS) {
    assert.equal(formatDocumentTitle(view, true), `${view} - Orizzonte`)
  }
})

test('formats all 7 views when the vault is locked', () => {
  for (const view of ALL_VIEWS) {
    assert.equal(formatDocumentTitle(view, false), `${view} (Archivio bloccato) - Orizzonte`)
  }
})

test('trims whitespace around view names', () => {
  assert.equal(formatDocumentTitle('  Portafoglio  ', true), 'Portafoglio - Orizzonte')
  assert.equal(formatDocumentTitle('\tSpese\n', false), 'Spese (Archivio bloccato) - Orizzonte')
})

test('falls back to Orizzonte when view is empty or whitespace-only', () => {
  assert.equal(formatDocumentTitle('', true), 'Orizzonte')
  assert.equal(formatDocumentTitle('', false), 'Orizzonte')
  assert.equal(formatDocumentTitle('   ', true), 'Orizzonte')
  assert.equal(formatDocumentTitle('\t\n ', false), 'Orizzonte')
})
