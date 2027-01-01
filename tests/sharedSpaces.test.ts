import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { initializeStorage } from '../src/vaultStorage.ts'
import { unlockVault } from '../src/ledgerVault.ts'
import type { Ledger, Space } from '../src/ledgerVault.ts'
import {
  LOCAL_PARTICIPANT_ID,
  addSpaceParticipant,
  buildSpaceCopilotSummary,
  calculateEqualSplits,
  calculatePercentageSplits,
  computeSpaceBalances,
  createSpace,
  deleteSharedExpense,
  exportSpaceCsv,
  exportSpaceText,
  normalizeSpace,
  parseParticipantNames,
  parsePercentageBps,
  recordSettlement,
  recordSharedExpense,
  updateSharedSpace,
  validateExactSplits,
  voidSettlement,
} from '../src/sharedSpaces.ts'
import { formatCents } from '../src/formatters.ts'
import { computeNetWorth, spaceNetBalanceCents } from '../src/netWorth.ts'
import { computePeriodCategorySpending } from '../src/categoriesBudgets.ts'

const STORAGE_KEY = 'orizzonte.private-ledger.v1' // Public localStorage identifier, not a credential. gitleaks:allow
const PASSPHRASE = 'passphrase-condivisi-test-1234'
const encoder = new TextEncoder()
const store = new Map<string, string>()

Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    get length() {
      return store.size
    },
  },
  configurable: true,
})

await initializeStorage()

beforeEach(async () => {
  store.clear()
  await initializeStorage()
})

test('creates multi-member space, parses participants, and allows adding new participants at any time', () => {
  const parsed = parseParticipantNames('Alex, Sam, Sara')
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.names, ['Alex', 'Sam', 'Sara'])

  assert.equal(parseParticipantNames('').ok, false)
  assert.equal(parseParticipantNames('Io, Alex').ok, false)
  assert.equal(parseParticipantNames('Alex, alex').ok, false)

  const space = createSpace('Cena amici', parsed.names)
  assert.equal(space.participants.length, 4)
  assert.equal(space.participants[0].id, LOCAL_PARTICIPANT_ID)
  assert.equal(space.participants[0].name, 'Io')

  const added = addSpaceParticipant(space, 'Luca')
  assert.equal(added.ok, true)
  if (!added.ok) return
  assert.equal(added.space.participants.length, 5)
  assert.equal(added.participant.name, 'Luca')

  // Rejects duplicate participant (case-insensitive)
  const dup = addSpaceParticipant(added.space, 'luca')
  assert.equal(dup.ok, false)
})

test('equal split distributes odd cents symmetrically so alternating payers yield zero net balance', () => {
  // Two-person odd-cent test (Acceptance criterion 2)
  const twoPerson: Space = {
    id: 'sp-2',
    name: 'Coppia',
    participants: [
      { id: 'me', name: 'Io', isLocal: true },
      { id: 'p2', name: 'Alex' },
    ],
    expenses: [
      {
        id: 'e1',
        date: '2026-12-01',
        label: 'Caffe 1',
        cents: 101,
        payer: 'me',
        splitMode: 'equal',
      },
      {
        id: 'e2',
        date: '2026-12-02',
        label: 'Caffe 2',
        cents: 101,
        payer: 'p2',
        splitMode: 'equal',
      },
    ],
    settlements: [],
  }
  const summary2 = computeSpaceBalances(twoPerson)
  assert.equal(summary2.myNetCents, 0)
  assert.equal(spaceNetBalanceCents(twoPerson), 0)
  assert.deepEqual(summary2.simplifiedTransfers, [])

  // Three-person odd-cent test: each pays 100 cents once -> everyone nets to 0
  const threePerson: Space = {
    id: 'sp-3',
    name: 'Casa',
    participants: [
      { id: 'me', name: 'Io', isLocal: true },
      { id: 'a', name: 'Alex' },
      { id: 'b', name: 'Sam' },
    ],
    expenses: [
      {
        id: 'e1',
        date: '2026-12-01',
        label: 'Pane 1',
        cents: 100,
        payer: 'me',
        splitMode: 'equal',
      },
      { id: 'e2', date: '2026-12-02', label: 'Pane 2', cents: 100, payer: 'a', splitMode: 'equal' },
      { id: 'e3', date: '2026-12-03', label: 'Pane 3', cents: 100, payer: 'b', splitMode: 'equal' },
    ],
    settlements: [],
  }
  const summary3 = computeSpaceBalances(threePerson)
  for (const b of summary3.balances) {
    assert.equal(b.cents, 0)
  }

  // Sum of shares always equals total cents
  const eq = calculateEqualSplits(1000, ['me', 'a', 'b'], 'me')
  assert.equal(eq.ok, true)
  if (eq.ok) {
    assert.equal(
      eq.splits.reduce((s, x) => s + x.cents, 0),
      1000,
    )
    assert.deepEqual(
      eq.splits.map((x) => x.cents),
      [334, 333, 333],
    )
  }
})

test('exact and percentage splits validate totals strictly and preserve zero rounding drift', () => {
  // Exact split validation
  const badExact = validateExactSplits(10_000, [
    { participantId: 'me', cents: 4_000 },
    { participantId: 'a', cents: 5_000 },
  ])
  assert.equal(badExact.ok, false)

  const negativeExact = validateExactSplits(10_000, [
    { participantId: 'me', cents: -100 },
    { participantId: 'a', cents: 10_100 },
  ])
  assert.equal(negativeExact.ok, false)

  const okExact = validateExactSplits(10_000, [
    { participantId: 'me', cents: 2_500 },
    { participantId: 'a', cents: 4_500 },
    { participantId: 'b', cents: 3_000 },
  ])
  assert.equal(okExact.ok, true)
  if (okExact.ok) {
    assert.equal(
      okExact.splits.reduce((s, x) => s + x.cents, 0),
      10_000,
    )
  }

  // Percentage parsing & validation
  assert.deepEqual(parsePercentageBps('33,33'), { ok: true, value: 3333 })
  assert.equal(parsePercentageBps('105').ok, false)
  assert.equal(parsePercentageBps('-5').ok, false)

  const badPct = calculatePercentageSplits(
    10_000,
    [
      { participantId: 'me', percentageBps: 5000 },
      { participantId: 'a', percentageBps: 4000 },
    ],
    'me',
  )
  assert.equal(badPct.ok, false)

  // 33.33% / 33.33% / 33.34% of 1001 cents -> exact sum 1001 cents
  const okPct = calculatePercentageSplits(
    1001,
    [
      { participantId: 'me', percentageBps: 3333 },
      { participantId: 'a', percentageBps: 3333 },
      { participantId: 'b', percentageBps: 3334 },
    ],
    'me',
  )
  assert.equal(okPct.ok, true)
  if (okPct.ok) {
    assert.equal(
      okPct.splits.reduce((s, x) => s + x.cents, 0),
      1001,
    )
  }
})

test('three-person cross-debts simplify into minimum repayment transfers', () => {
  // Io pays 60 EUR for Io, Alex, Sam -> Alex owes 20, Sam owes 20
  // Alex pays 30 EUR for Io, Alex, Sam -> Io owes 10, Sam owes 10
  // Net: Io +30, Alex 0, Sam -30 -> Simplified: Sam -> Io 30 EUR (1 transfer instead of 3!)
  const space: Space = {
    id: 'sp-trip',
    name: 'Viaggio',
    participants: [
      { id: 'me', name: 'Io', isLocal: true },
      { id: 'alex', name: 'Alex' },
      { id: 'sam', name: 'Sam' },
    ],
    expenses: [
      {
        id: 'e1',
        date: '2026-12-01',
        label: 'Hotel',
        cents: 6_000,
        payer: 'me',
        splitMode: 'equal',
      },
      {
        id: 'e2',
        date: '2026-12-02',
        label: 'Cena',
        cents: 3_000,
        payer: 'alex',
        splitMode: 'equal',
      },
    ],
    settlements: [],
  }

  const summary = computeSpaceBalances(space)
  assert.equal(summary.myNetCents, 3_000)
  assert.equal(summary.balances.find((b) => b.participantId === 'alex')?.cents, 0)
  assert.equal(summary.balances.find((b) => b.participantId === 'sam')?.cents, -3_000)
  assert.equal(summary.simplifiedTransfers.length, 1)
  assert.deepEqual(summary.simplifiedTransfers[0], {
    fromParticipantId: 'sam',
    fromName: 'Sam',
    toParticipantId: 'me',
    toName: 'Io',
    cents: 3_000,
  })
})

test('records settlements, updates balances, and voids settlements while preserving audit trail', () => {
  const space = createSpace('Casa', ['Alex', 'Sam'])
  const alexId = space.participants[1].id
  const samId = space.participants[2].id
  let ledger: Ledger = {
    accounts: [{ id: 'acc-1', name: 'ING', provider: 'ING', opening: 100_000 }],
    movements: [],
    spaces: [space],
  }

  const splits = calculateEqualSplits(
    9_000,
    [LOCAL_PARTICIPANT_ID, alexId, samId],
    LOCAL_PARTICIPANT_ID,
  )
  assert.equal(splits.ok, true)
  if (!splits.ok) return

  ledger = recordSharedExpense(ledger, {
    spaceId: space.id,
    date: '2026-12-05',
    label: 'Spesa supermercato',
    cents: 9_000,
    payer: LOCAL_PARTICIPANT_ID,
    splitMode: 'equal',
    splits: splits.splits,
    linkAccountId: 'acc-1',
  })

  // The account reflects the full payment; spending reflects the personal share.
  assert.equal(ledger.movements.length, 1)
  assert.equal(ledger.movements[0].account, 'acc-1')
  assert.equal(ledger.movements[0].date, '2026-12-05')
  assert.equal(ledger.movements[0].kind, 'expense')
  assert.equal(ledger.movements[0].cents, -9_000)
  assert.equal(ledger.movements[0].personalExpenseCents, 3_000)
  assert.equal(computeNetWorth(ledger).bankCashCents, 91_000)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, 97_000)

  assert.equal(computeSpaceBalances(ledger.spaces[0]).myNetCents, 6_000)

  // Alex settles 30 EUR to Io and links repayment to personal account
  ledger = recordSettlement(ledger, {
    spaceId: space.id,
    date: '2026-12-06',
    fromParticipantId: alexId,
    toParticipantId: LOCAL_PARTICIPANT_ID,
    cents: 3_000,
    note: 'Bonifico',
    linkAccountId: 'acc-1',
  })

  assert.equal(computeSpaceBalances(ledger.spaces[0]).myNetCents, 3_000)
  assert.equal(ledger.movements.length, 2)
  assert.equal(ledger.movements[1].kind, 'income')
  assert.equal(ledger.movements[1].cents, 3_000)
  assert.equal(computeNetWorth(ledger).bankCashCents, 94_000)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, 97_000)

  // Void the settlement and remove linked personal movement
  const settlementId = ledger.spaces[0].settlements![0].id
  ledger = voidSettlement(ledger, space.id, settlementId, true, '2026-12-06T12:00:00Z')

  // Balance restored to +60 EUR, settlement retained with voidedAt audit trail, linked movement removed
  assert.equal(computeSpaceBalances(ledger.spaces[0]).myNetCents, 6_000)
  assert.equal(ledger.spaces[0].settlements!.length, 1)
  assert.equal(ledger.spaces[0].settlements![0].voidedAt, '2026-12-06T12:00:00Z')
  assert.equal(ledger.movements.length, 1)

  // Delete shared expense and remove its linked movement
  const expenseId = ledger.spaces[0].expenses[0].id
  ledger = deleteSharedExpense(ledger, space.id, expenseId, true)
  assert.equal(ledger.spaces[0].expenses.length, 0)
  assert.equal(ledger.movements.length, 0)
})

test('legacy encrypted vault with single-member space unlocks cleanly and migrates in memory without data loss', async () => {
  const legacyLedger = {
    accounts: [{ id: 'acc-1', name: 'Conto', provider: 'ING', opening: 50_000 }],
    movements: [],
    spaces: [
      {
        id: 'legacy-space-1',
        name: 'Appartamento',
        member: 'Giulia',
        expenses: [
          { id: 'le-1', label: 'Bolletta luce', cents: 8_501, payer: 'me' },
          { id: 'le-2', label: 'Bolletta gas', cents: 8_501, payer: 'other' },
        ],
      },
    ],
  }

  // Encrypt as legacy v1 envelope directly
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(PASSPHRASE),
    'PBKDF2',
    false,
    ['deriveKey'],
  )
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(JSON.stringify(legacyLedger)),
  )
  store.set(
    STORAGE_KEY,
    JSON.stringify({ salt: [...salt], iv: [...iv], data: [...new Uint8Array(encrypted)] }),
  )

  const unlocked = await unlockVault(PASSPHRASE)
  assert.equal(unlocked.ledger.spaces.length, 1)

  const normalized = normalizeSpace(unlocked.ledger.spaces[0])
  assert.equal(normalized.name, 'Appartamento')
  assert.deepEqual(
    normalized.participants.map((p) => ({ id: p.id, name: p.name })),
    [
      { id: 'me', name: 'Io' },
      { id: 'other', name: 'Giulia' },
    ],
  )
  assert.equal(normalized.expenses.length, 2)
  assert.equal(normalized.settlements.length, 0)
  // Two identical odd-cent expenses paid by alternating participants net to 0
  assert.equal(computeSpaceBalances(normalized).myNetCents, 0)
})

test('exports valid CSV and plain text with dates, descriptions, payers, split details, and settlements', () => {
  const space: Space = {
    id: 'sp-export',
    name: 'Cena, "Gruppo"',
    participants: [
      { id: 'me', name: 'Io', isLocal: true },
      { id: 'a', name: 'Alex' },
      { id: 'b', name: 'Sam' },
    ],
    expenses: [
      {
        id: 'exp-1',
        date: '2026-12-10',
        label: 'Pizzeria, bevande',
        cents: 6_000,
        payer: 'me',
        splitMode: 'exact',
        splits: [
          { participantId: 'me', cents: 2_000 },
          { participantId: 'a', cents: 2_500 },
          { participantId: 'b', cents: 1_500 },
        ],
      },
    ],
    settlements: [
      {
        id: 'set-1',
        date: '2026-12-11',
        fromParticipantId: 'a',
        toParticipantId: 'me',
        cents: 2_500,
        note: 'Satispay',
      },
      {
        id: 'set-2',
        date: '2026-12-11',
        fromParticipantId: 'b',
        toParticipantId: 'me',
        cents: 1_500,
        voidedAt: '2026-12-11T18:00:00Z',
      },
    ],
  }

  const csv = exportSpaceCsv(space)
  const lines = csv.split('\r\n')
  assert.equal(
    lines[0],
    'Tipo,Data,Descrizione,Pagato da,Destinatario,Importo EUR,Modalita,Ripartizione,Stato',
  )
  assert.ok(
    lines.some(
      (line) =>
        line.includes('"Pizzeria, bevande"') &&
        line.includes('2026-12-10') &&
        line.includes('60.00'),
    ),
  )
  assert.ok(
    lines.some(
      (line) =>
        line.includes('Regolamento') && line.includes('Satispay') && line.includes('Attivo'),
    ),
  )
  assert.ok(lines.some((line) => line.includes('Regolamento') && line.includes('Annullato')))
  assert.ok(
    lines.some(
      (line) =>
        line.includes('Trasferimento suggerito') && line.includes('Sam') && line.includes('15.00'),
    ),
  )

  const text = exportSpaceText(space, formatCents)
  assert.ok(text.includes('Spazio condiviso: Cena, "Gruppo"'))
  assert.ok(text.includes('Pizzeria, bevande'))
  assert.ok(text.includes('Sam -> Io'))
  assert.ok(text.includes('[ANNULLATO]'))
})

test('LocalCopilot space summary excludes all raw internal IDs', () => {
  const space: Space = {
    id: 'secret-space-uuid-999',
    name: 'Vacanza',
    participants: [
      { id: 'me', name: 'Io', isLocal: true },
      { id: 'secret-participant-uuid-888', name: 'Alex' },
    ],
    expenses: [
      {
        id: 'secret-expense-uuid-777',
        date: '2026-12-12',
        label: 'Treno',
        cents: 4_000,
        payer: 'me',
        splitMode: 'equal',
        linkedMovementId: 'secret-movement-uuid-666',
        linkedAccountId: 'secret-account-uuid-555',
      },
    ],
    settlements: [
      {
        id: 'secret-settlement-uuid-444',
        date: '2026-12-13',
        fromParticipantId: 'secret-participant-uuid-888',
        toParticipantId: 'me',
        cents: 1_000,
        linkedMovementId: 'secret-movement-uuid-333',
      },
    ],
  }

  const serialized = JSON.stringify(buildSpaceCopilotSummary(space, formatCents))
  assert.ok(serialized.includes('Vacanza'))
  assert.ok(serialized.includes('Alex'))
  assert.ok(serialized.includes('Treno'))
  assert.ok(!serialized.includes('secret-space-uuid-999'))
  assert.ok(!serialized.includes('secret-participant-uuid-888'))
  assert.ok(!serialized.includes('secret-expense-uuid-777'))
  assert.ok(!serialized.includes('secret-movement-uuid-666'))
  assert.ok(!serialized.includes('secret-account-uuid-555'))
  assert.ok(!serialized.includes('secret-settlement-uuid-444'))
  assert.ok(!serialized.includes('secret-movement-uuid-333'))
})

test('a partner payment affects personal spending and debt before it affects bank cash', () => {
  const space = createSpace('Casa', ['Alex'])
  const partnerId = space.participants[1].id
  const account = { id: 'bank', name: 'Banco', provider: '', opening: 100_000 }
  let ledger = recordSharedExpense(
    { accounts: [account], movements: [], spaces: [space] },
    {
      spaceId: space.id,
      date: '2026-12-01',
      label: 'Cena',
      cents: 6_000,
      payer: partnerId,
      splitMode: 'exact',
      splits: [
        { participantId: 'me', cents: 2_000 },
        { participantId: partnerId, cents: 4_000 },
      ],
      linkAccountId: account.id,
    },
  )
  assert.equal(computeNetWorth(ledger).bankCashCents, 100_000)
  assert.equal(computeNetWorth(ledger).sharedNetCents, -2_000)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, 98_000)
  assert.equal(computePeriodCategorySpending(ledger.movements)[0]?.spentCents, 2_000)

  ledger = recordSettlement(ledger, {
    spaceId: space.id,
    date: '2026-12-03',
    fromParticipantId: 'me',
    toParticipantId: partnerId,
    cents: 2_000,
    linkAccountId: account.id,
  })
  assert.equal(computeNetWorth(ledger).bankCashCents, 98_000)
  assert.equal(computeNetWorth(ledger).sharedNetCents, 0)
  assert.equal(computeNetWorth(ledger).totalNetWorthCents, 98_000)
  assert.equal(computePeriodCategorySpending(ledger.movements)[0]?.spentCents, 2_000)
})

test('editing a legacy space and expense preserves IDs, original participants and an absent date', () => {
  const legacy: Ledger = {
    accounts: [],
    movements: [],
    spaces: [
      {
        id: 'space',
        name: 'Casa',
        member: 'Alex',
        expenses: [{ id: 'dinner', label: 'Cena', cents: 4_000, payer: 'other' }],
      },
    ],
  }
  const renamed = updateSharedSpace(legacy, 'space', {
    name: 'Casa nuova',
    legacyMember: 'Alessio',
  })
  const edited = recordSharedExpense(renamed, {
    spaceId: 'space',
    expenseId: 'dinner',
    label: 'Pranzo',
    payer: 'me',
    cents: 5_000,
    splitMode: 'equal',
    splits: [
      { participantId: 'me', cents: 2_500 },
      { participantId: 'other', cents: 2_500 },
    ],
  })
  const normalized = normalizeSpace(edited.spaces[0])
  assert.equal(normalized.name, 'Casa nuova')
  assert.deepEqual(
    normalized.participants.map(({ id, name }) => [id, name]),
    [
      ['me', 'Io'],
      ['other', 'Alessio'],
    ],
  )
  assert.equal(normalized.expenses.length, 1)
  assert.equal(normalized.expenses[0].id, 'dinner')
  assert.equal(normalized.expenses[0].date, undefined)
  assert.equal(computeSpaceBalances(normalized).myNetCents, 2_500)
})

test('space CSV neutralizes formulas in text and keeps negative amounts as numbers', () => {
  const space = createSpace('Casa', ['=Alex'])
  const other = space.participants![1].id
  const csv = exportSpaceCsv({
    ...space,
    expenses: [{ id: 'e-1', label: '=1+1', cents: 1_000, payer: other, date: '2026-12-01' }],
  })
  const rows = csv.split('\r\n')
  assert.ok(rows[1].startsWith("Spesa,2026-12-01,'=1+1,'=Alex,,10.00,"))
  assert.ok(!/(^|[,;"]\s*)=/m.test(csv))
  assert.match(csv, /,-5\.00,/)
})
