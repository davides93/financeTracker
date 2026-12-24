import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { focusFirstInvalid } from '../src/useFieldErrors.ts'

type MockElement = {
  id: string
  order: number
  focused: boolean
  focus: () => void
  compareDocumentPosition: (other: MockElement) => number
}

function withMockDocument(elements: MockElement[], fn: () => void) {
  const previous = (globalThis as { document?: unknown }).document
  const byId = new Map(elements.map((el) => [el.id, el]))
  Object.defineProperty(globalThis, 'document', {
    value: {
      getElementById(id: string) {
        return byId.get(id) ?? null
      },
    },
    configurable: true,
  })
  try {
    fn()
  } finally {
    if (previous === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      Object.defineProperty(globalThis, 'document', {
        value: previous,
        configurable: true,
      })
    }
  }
}

function makeMockElement(id: string, order: number): MockElement {
  const el: MockElement = {
    id,
    order,
    focused: false,
    focus() {
      el.focused = true
    },
    compareDocumentPosition(other: MockElement) {
      if (el.order < other.order) return 4 // DOCUMENT_POSITION_FOLLOWING
      if (el.order > other.order) return 2 // DOCUMENT_POSITION_PRECEDING
      return 0
    },
  }
  return el
}

test('focusFirstInvalid focuses the first invalid control in DOM order regardless of error key order', () => {
  const dateEl = makeMockElement('f-date', 1)
  const labelEl = makeMockElement('f-label', 2)
  const amountEl = makeMockElement('f-amount', 3)

  withMockDocument([dateEl, labelEl, amountEl], () => {
    const focused = focusFirstInvalid(
      {
        amount: 'Importo non valido.',
        label: 'Inserisci una descrizione.',
      },
      (field) => `f-${field}`,
    )
    assert.equal(focused, labelEl as unknown as HTMLElement)
    assert.equal(labelEl.focused, true)
    assert.equal(amountEl.focused, false)
    assert.equal(dateEl.focused, false)
  })
})

test('focusFirstInvalid returns null when errors are empty or no matching DOM elements exist', () => {
  const nameEl = makeMockElement('f-name', 1)
  withMockDocument([nameEl], () => {
    assert.equal(
      focusFirstInvalid({}, (field) => `f-${field}`),
      null,
    )
    assert.equal(
      focusFirstInvalid({ missing: 'Errore' }, (field) => `f-${field}`),
      null,
    )
    assert.equal(nameEl.focused, false)
  })
})

test('FormField supports compact layout, visually hidden labels, aria-invalid, and aria-describedby', () => {
  const tsx = readFileSync(new URL('../src/FormField.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/FormField.css', import.meta.url), 'utf8')

  assert.match(tsx, /compact\s*=\s*false/)
  assert.match(tsx, /hideLabel\s*=\s*false/)
  assert.match(tsx, /form-field-compact/)
  assert.match(tsx, /className=\{hideLabel \? 'sr-only' : undefined\}/)
  assert.match(tsx, /'aria-invalid':\s*true/)
  assert.match(tsx, /'aria-describedby':\s*(errorId|describedBy)/)
  assert.match(css, /\.sr-only\s*\{/)
  assert.match(css, /\.form-field\.form-field-compact\s*\{/)
  assert.match(css, /\.form-field\.form-field-invalid input[\s\S]*?border:\s*1\.5px solid #b91c1c/)
})

test('PrivateLedger account and movement inline edit forms use noValidate, compact FormField, focusFirstInvalid, and do not route validation to status-error', () => {
  const source = readFileSync(new URL('../src/PrivateLedger.tsx', import.meta.url), 'utf8')

  assert.doesNotMatch(
    source,
    /function submitInline\(/,
    'submitInline should be removed so inline validation errors never throw into status-error',
  )

  const inlineForms = source.match(/<form\s+noValidate\s+className="inline-edit-form"/g) ?? []
  assert.equal(
    inlineForms.length,
    2,
    'Expected both inline edit forms in PrivateLedger.tsx to have noValidate',
  )

  for (const hookName of ['editAccountErrors', 'editMovementErrors']) {
    assert.match(source, new RegExp(`const ${hookName} = useFieldErrors\\(\\)`))
    assert.match(source, new RegExp(`${hookName}\\.focusFirstInvalid\\(`))
    assert.match(source, new RegExp(`${hookName}\\.clearField\\(`))
    assert.match(source, new RegExp(`${hookName}\\.clearAll\\(`))
  }
})

test('CategoriesBudgetsSection inline edit row uses compact FormField with hideLabel and removes table-top inlineError alert', () => {
  const source = readFileSync(
    new URL('../src/CategoriesBudgetsSection.tsx', import.meta.url),
    'utf8',
  )

  assert.doesNotMatch(
    source,
    /const \[inlineError, setInlineError\]/,
    'Unlinked inlineError state should be removed',
  )
  assert.doesNotMatch(source, /className="csv-alert"\{inlineError\}/)
  assert.match(source, /const editCategoryErrors = useFieldErrors\(\)/)
  assert.match(source, /editCategoryErrors\.focusFirstInvalid\(/)
  assert.match(source, /editCategoryErrors\.clearField\('name'\)/)
  assert.match(source, /editCategoryErrors\.clearField\('budget'\)/)
  assert.match(
    source,
    /<FormField[\s\S]*?compact[\s\S]*?hideLabel[\s\S]*?id=\{editCategoryErrors\.fieldId\('name'\)\}/,
  )
  assert.match(
    source,
    /<FormField[\s\S]*?compact[\s\S]*?hideLabel[\s\S]*?id=\{editCategoryErrors\.fieldId\('budget'\)\}/,
  )
})

test('RecurringQueue amount override input uses compact FormField with hideLabel and focusFirstInvalid', () => {
  const source = readFileSync(new URL('../src/RecurringQueue.tsx', import.meta.url), 'utf8')

  assert.doesNotMatch(
    source,
    /className="recurring-row-error"/,
    'Unlinked recurring-row-error paragraph should be removed',
  )
  assert.match(source, /const amountErrors = useFieldErrors\(\)/)
  assert.match(source, /amountErrors\.focusFirstInvalid\(/)
  assert.match(source, /amountErrors\.clearField\('amount'\)/)
  assert.match(
    source,
    /<FormField[\s\S]*?compact[\s\S]*?hideLabel[\s\S]*?id=\{amountErrors\.fieldId\('amount'\)\}/,
  )
})
