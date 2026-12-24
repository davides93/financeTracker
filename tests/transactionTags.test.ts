import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildTagSuggestions,
  collectLedgerTags,
  extractTags,
  MAX_MOVEMENT_NOTES_LENGTH,
  normalizeMovementNotes,
  normalizeTag,
  splitNotesAndTags,
} from '../src/transactionTags.ts'
import type { Movement } from '../src/ledgerVault.ts'

test('extractTags normalizes lowercase tags, deduplicates, and ignores lone # or fragments', () => {
  assert.deepEqual(extractTags('Biglietto treno #Viaggio-Roma #rimborso #viaggio-roma'), [
    '#viaggio-roma',
    '#rimborso',
  ])
  assert.deepEqual(extractTags('Solo testo senza tag'), [])
  assert.deepEqual(extractTags('# #   test # !'), [])
  assert.deepEqual(extractTags('Vedi https://example.com#anchor e email@test#123'), [])
  assert.deepEqual(extractTags('(#città_2026), #lavoro'), ['#città_2026', '#lavoro'])
  assert.deepEqual(extractTags(undefined), [])
})

test('normalizeTag and normalizeMovementNotes enforce trimming, omission, and 500-char limit', () => {
  assert.equal(normalizeTag('Viaggio-Roma'), '#viaggio-roma')
  assert.equal(normalizeTag('#Rimborso'), '#rimborso')
  assert.equal(normalizeTag('#'), null)
  assert.equal(normalizeTag('   '), null)

  assert.equal(normalizeMovementNotes(undefined), undefined)
  assert.equal(normalizeMovementNotes('   '), undefined)
  assert.equal(normalizeMovementNotes('  Hotel #viaggio-roma  '), 'Hotel #viaggio-roma')
  assert.equal(
    normalizeMovementNotes('a'.repeat(MAX_MOVEMENT_NOTES_LENGTH))?.length,
    MAX_MOVEMENT_NOTES_LENGTH,
  )
  assert.throws(() => normalizeMovementNotes('a'.repeat(MAX_MOVEMENT_NOTES_LENGTH + 1)), /500/)
})

test('splitNotesAndTags separates display text from clickable tag chips', () => {
  assert.deepEqual(splitNotesAndTags('Biglietti trasferta #viaggio-roma #rimborso'), {
    text: 'Biglietti trasferta',
    tags: ['#viaggio-roma', '#rimborso'],
  })
  assert.deepEqual(splitNotesAndTags('#viaggio-roma'), { text: '', tags: ['#viaggio-roma'] })
  assert.deepEqual(splitNotesAndTags('Solo nota'), { text: 'Solo nota', tags: [] })
})

test('collectLedgerTags orders by frequency then alphabetically and buildTagSuggestions completes inline #tags', () => {
  const movements: Movement[] = [
    {
      id: '1',
      account: 'a1',
      date: '2026-12-01',
      label: 'A',
      cents: -100,
      kind: 'expense',
      notes: 'Hotel #viaggio-roma #rimborso',
    },
    {
      id: '2',
      account: 'a1',
      date: '2026-12-02',
      label: 'B',
      cents: -200,
      kind: 'expense',
      notes: 'Treno #viaggio-roma',
    },
    {
      id: '3',
      account: 'a1',
      date: '2026-12-03',
      label: 'C',
      cents: -300,
      kind: 'expense',
      notes: 'Abbonamento #lavoro',
    },
  ]
  const tags = collectLedgerTags(movements)
  assert.deepEqual(tags, ['#viaggio-roma', '#lavoro', '#rimborso'])

  assert.deepEqual(buildTagSuggestions('Prenotazione #via', tags), ['Prenotazione #viaggio-roma'])
  assert.deepEqual(buildTagSuggestions('', tags), ['#viaggio-roma', '#lavoro', '#rimborso'])
})
