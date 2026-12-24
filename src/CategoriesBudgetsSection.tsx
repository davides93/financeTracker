import { useMemo, useState } from 'react'
import { formatCents } from './formatters'
import type { Category, CategoryColorToken, Ledger } from './ledgerVault'
import {
  applyPayeeRulesToLedger,
  buildCategoryMap,
  CATEGORY_COLORS,
  createCategory,
  createPayeeRule,
  deleteCategory,
  deletePayeeRule,
  formatYearMonthIt,
  getCategoryColor,
  isValidCategoryColor,
  movePayeeRule,
  removeCategoryBudget,
  renameCategory,
  stepYearMonth,
  upsertCategoryBudget,
} from './categoriesBudgets'
import type { MonthlyCategoryBreakdown } from './categoriesBudgets'
import { countUncategorizedMovements } from './privateLedgerDerivations'
import { FormErrorSummary, FormField } from './FormField'
import { ScrollableTableRegion } from './ScrollableTableRegion'
import { BudgetProgressBar } from './ProgressBars'
import { useFieldErrors } from './useFieldErrors'
import type { FieldErrors } from './useFieldErrors'

const money = formatCents
const signedMoney = (cents: number) => (cents > 0 ? `+${money(cents)}` : money(cents))

function parsePositiveOrZeroCents(
  value: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = value.trim()
  if (!trimmed) return { ok: false, error: 'Inserisci un importo in EUR.' }
  const normalized = trimmed.replace(',', '.')
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(normalized)) {
    return { ok: false, error: 'Inserisci un importo non negativo con al massimo due decimali.' }
  }
  return { ok: true, value: Math.round(Number(normalized) * 100) }
}

function centsToInput(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',')
}

export function CategoryBadge({ category }: { category: Category }) {
  const meta = getCategoryColor(category.color)
  return (
    <span
      className="category-pill"
      style={{ backgroundColor: meta.softBg, color: meta.accent, borderColor: `${meta.accent}33` }}
    >
      <span className="category-dot" style={{ backgroundColor: meta.accent }} aria-hidden="true" />
      {category.name}
    </span>
  )
}

export function MonthlyBudgetPanel({
  breakdown,
  selectedMonth,
  onChangeMonth,
  onNavigateToSpese,
}: {
  breakdown: MonthlyCategoryBreakdown
  selectedMonth: string
  onChangeMonth: (month: string) => void
  onNavigateToSpese?: () => void
}) {
  const hasCategories = breakdown.rows.length > 0
  const hasAnyBudget = breakdown.rows.some((r) => r.hasBudget)

  return (
    <article
      className="panel investment-panel budget-panel"
      aria-label="Budget mensile per categoria"
    >
      <div className="budget-panel-header">
        <div>
          <h2>Budget mensile per categoria</h2>
          <p className="budget-panel-subtitle">
            {formatYearMonthIt(selectedMonth)} · i trasferimenti tra conti sono esclusi dalle spese
            di categoria
          </p>
        </div>
        <div className="budget-month-controls" role="group" aria-label="Seleziona mese del budget">
          <button
            type="button"
            className="quiet-button"
            aria-label="Mese precedente"
            onClick={() => onChangeMonth(stepYearMonth(selectedMonth, -1))}
          >
            ←
          </button>
          <input
            type="month"
            aria-label="Mese di riferimento"
            value={selectedMonth}
            onChange={(e) => {
              if (e.target.value) onChangeMonth(e.target.value)
            }}
          />
          <button
            type="button"
            className="quiet-button"
            aria-label="Mese successivo"
            onClick={() => onChangeMonth(stepYearMonth(selectedMonth, 1))}
          >
            →
          </button>
        </div>
      </div>

      {breakdown.unpricedCurrencies.length > 0 && (
        <p className="account-fx-missing" role="status">
          Tasso di cambio verso EUR mancante per {breakdown.unpricedCurrencies.join(', ')}: le spese
          in questa valuta non sono comprese in speso, riporto e residuo.
        </p>
      )}

      {!hasCategories && breakdown.uncategorizedSpentCents === 0 ? (
        <p className="budget-empty-hint">
          Nessuna categoria definita.{' '}
          {onNavigateToSpese ? (
            <button type="button" className="inline-nav-link" onClick={onNavigateToSpese}>
              Crea categorie e budget in Spese
            </button>
          ) : (
            'Crea categorie e imposta i limiti mensili qui sotto per monitorare le spese.'
          )}
        </p>
      ) : (
        <>
          <div className="budget-summary-grid">
            <div className="budget-stat">
              <span>Budget mensile</span>
              <strong>{hasAnyBudget ? money(breakdown.totalBudgetedCents) : '—'}</strong>
            </div>
            <div className="budget-stat">
              <span>Riporto</span>
              <strong
                className={
                  breakdown.totalRolloverCents > 0
                    ? 'positive'
                    : breakdown.totalRolloverCents < 0
                      ? 'negative'
                      : ''
                }
              >
                {hasAnyBudget ? signedMoney(breakdown.totalRolloverCents) : '—'}
              </strong>
            </div>
            <div className="budget-stat">
              <span>Speso nel mese</span>
              <strong>{money(breakdown.totalSpentCents)}</strong>
            </div>
            <div className="budget-stat">
              <span>Residuo</span>
              <strong
                className={
                  hasAnyBudget ? (breakdown.totalRemainingCents < 0 ? 'negative' : 'positive') : ''
                }
              >
                {hasAnyBudget ? money(breakdown.totalRemainingCents) : '—'}
              </strong>
            </div>
          </div>

          <ScrollableTableRegion aria-label="Tabella budget mensile per categoria">
            <table className="csv-table budget-table">
              <thead>
                <tr>
                  <th scope="col">Categoria</th>
                  <th scope="col" className="num">
                    Budget
                  </th>
                  <th scope="col" className="num">
                    Riporto
                  </th>
                  <th scope="col" className="num">
                    Speso
                  </th>
                  <th scope="col" className="num">
                    Residuo
                  </th>
                  <th scope="col">Avanzamento</th>
                </tr>
              </thead>
              <tbody>
                {breakdown.rows.map((row) => {
                  const pct =
                    row.hasBudget && row.availableCents > 0
                      ? Math.min(
                          100,
                          Math.max(0, Math.round((row.spentCents / row.availableCents) * 100)),
                        )
                      : row.hasBudget && row.spentCents > 0
                        ? 100
                        : 0
                  const overspent = row.hasBudget && row.remainingCents < 0
                  const colorMeta = getCategoryColor(row.category.color)
                  return (
                    <tr key={row.category.id}>
                      <td>
                        <div className="budget-cat-cell">
                          <CategoryBadge category={row.category} />
                          {row.rolloverEnabled && (
                            <span className="rollover-tag">Riporto attivo</span>
                          )}
                        </div>
                      </td>
                      <td className="num">{row.hasBudget ? money(row.budgetedCents) : '—'}</td>
                      <td
                        className={`num ${row.rolloverEnabled ? (row.rolloverCents > 0 ? 'positive' : row.rolloverCents < 0 ? 'negative' : '') : ''}`}
                      >
                        {row.rolloverEnabled ? signedMoney(row.rolloverCents) : '—'}
                      </td>
                      <td className="num">{money(row.spentCents)}</td>
                      <td
                        className={`num ${row.hasBudget ? (overspent ? 'negative' : 'positive') : ''}`}
                      >
                        {row.hasBudget ? money(row.remainingCents) : '—'}
                      </td>
                      <td>
                        {row.hasBudget ? (
                          <BudgetProgressBar
                            label={`Avanzamento budget ${row.category.name}`}
                            pct={pct}
                            fillColor={overspent ? '#b33827' : colorMeta.accent}
                            overspent={overspent}
                          />
                        ) : (
                          <span className="budget-no-limit">Senza limite</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {breakdown.uncategorizedSpentCents > 0 && (
                  <tr className="budget-uncategorized-row">
                    <td>
                      <span className="category-pill uncategorized">Senza categoria</span>
                    </td>
                    <td className="num">—</td>
                    <td className="num">—</td>
                    <td className="num">{money(breakdown.uncategorizedSpentCents)}</td>
                    <td className="num">—</td>
                    <td>
                      <span className="budget-no-limit">Da classificare</span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </ScrollableTableRegion>
        </>
      )}
    </article>
  )
}

const categoryFieldLabels: Record<string, string> = {
  name: 'Nome categoria',
  budget: 'Budget mensile in EUR (facoltativo)',
}

const ruleFieldLabels: Record<string, string> = {
  keyword: 'Parola chiave',
  categoryId: 'Categoria',
}

export function CategoryManagementPanel({
  ledger,
  activeMonth,
  busy,
  onUpdateLedger,
}: {
  ledger: Ledger
  activeMonth: string
  busy: boolean
  onUpdateLedger: (update: (current: Ledger) => Ledger, noticeMessage: string) => Promise<void>
}) {
  const categories = useMemo(() => ledger.categories ?? [], [ledger.categories])
  const payeeRules = ledger.payeeRules ?? []
  const budgets = useMemo(() => ledger.budgets ?? [], [ledger.budgets])
  const categoryMap = useMemo(() => buildCategoryMap(categories), [categories])
  const budgetByCategory = useMemo(() => new Map(budgets.map((b) => [b.categoryId, b])), [budgets])

  const categoryErrors = useFieldErrors()
  const editCategoryErrors = useFieldErrors()
  const ruleErrors = useFieldErrors()
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [editColor, setEditColor] = useState<CategoryColorToken>('forest')
  const [editBudget, setEditBudget] = useState('')
  const [editRollover, setEditRollover] = useState(false)

  function startEdit(cat: Category) {
    const budget = budgetByCategory.get(cat.id)
    setEditingCategoryId(cat.id)
    setEditName(cat.name)
    setEditColor(cat.color ?? 'forest')
    setEditBudget(budget ? centsToInput(budget.monthlyLimitCents) : '')
    setEditRollover(Boolean(budget?.rollover))
    editCategoryErrors.clearAll()
  }

  function cancelEdit() {
    setEditingCategoryId(null)
    editCategoryErrors.clearAll()
  }

  async function saveCategoryEdit(catId: string) {
    const nextErrors: FieldErrors = {}
    const previewRename = renameCategory(ledger, catId, editName, editColor)
    if (!previewRename.ok) {
      nextErrors.name = previewRename.error
    }

    let parsedBudgetCents: number | null = null
    if (editBudget.trim()) {
      const parsed = parsePositiveOrZeroCents(editBudget)
      if (!parsed.ok) {
        nextErrors.budget = parsed.error
      } else {
        parsedBudgetCents = parsed.value
      }
    }

    if (Object.keys(nextErrors).length > 0) {
      editCategoryErrors.setErrors(nextErrors)
      queueMicrotask(() => editCategoryErrors.focusFirstInvalid(nextErrors))
      return
    }

    editCategoryErrors.clearAll()
    await onUpdateLedger((current) => {
      const renamed = renameCategory(current, catId, editName, editColor)
      if (!renamed.ok) throw new Error(renamed.error)
      if (parsedBudgetCents !== null) {
        const withBudget = upsertCategoryBudget(
          renamed.ledger,
          catId,
          parsedBudgetCents,
          editRollover,
          activeMonth,
        )
        if (!withBudget.ok) throw new Error(withBudget.error)
        return withBudget.ledger
      }
      return removeCategoryBudget(renamed.ledger, catId)
    }, 'Categoria e budget aggiornati.')
    setEditingCategoryId(null)
  }

  const uncategorizedCount = useMemo(
    () => countUncategorizedMovements(ledger.movements, categoryMap),
    [ledger.movements, categoryMap],
  )

  return (
    <article className="panel investment-panel category-mgmt-panel">
      <h2>Categorie, budget e regole automatiche</h2>
      <p>
        Organizza le spese con categorie personalizzate, imposta limiti mensili con riporto
        facoltativo e automatizza la classificazione tramite parole chiave.
      </p>

      <section className="mgmt-section" aria-label="Nuova categoria">
        <h3>Nuova categoria</h3>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const data = new FormData(form)
            const name = String(data.get('name') ?? '').trim()
            const rawColor = String(data.get('color') ?? 'forest')
            const color: CategoryColorToken = isValidCategoryColor(rawColor) ? rawColor : 'forest'
            const rawBudget = String(data.get('budget') ?? '').trim()
            const rollover = data.get('rollover') === 'on'

            const nextErrors: FieldErrors = {}
            const check = createCategory(ledger, name, color)
            if (!check.ok) nextErrors.name = check.error

            let budgetCents: number | null = null
            if (rawBudget) {
              const parsed = parsePositiveOrZeroCents(rawBudget)
              if (!parsed.ok) nextErrors.budget = parsed.error
              else budgetCents = parsed.value
            }

            if (Object.keys(nextErrors).length > 0) {
              categoryErrors.setErrors(nextErrors)
              return
            }

            categoryErrors.clearErrors()
            void onUpdateLedger((current) => {
              const created = createCategory(current, name, color)
              if (!created.ok) throw new Error(created.error)
              if (budgetCents !== null) {
                const budgeted = upsertCategoryBudget(
                  created.ledger,
                  created.category.id,
                  budgetCents,
                  rollover,
                  activeMonth,
                )
                if (!budgeted.ok) throw new Error(budgeted.error)
                return budgeted.ledger
              }
              return created.ledger
            }, `Categoria "${name}" creata.`).then(() => {
              form.reset()
            })
          }}
        >
          <FormErrorSummary
            errors={categoryErrors.errors}
            fieldLabels={categoryFieldLabels}
            fieldId={categoryErrors.fieldId}
            submitCount={categoryErrors.submitCount}
          />
          <FormField
            label="Nome categoria"
            id={categoryErrors.fieldId('name')}
            error={categoryErrors.errors.name}
          >
            {(props) => (
              <input
                {...props}
                name="name"
                maxLength={60}
                required
                placeholder="Es. Spesa alimentare"
                onChange={() => categoryErrors.clearField('name')}
              />
            )}
          </FormField>
          <FormField label="Colore" id={categoryErrors.fieldId('color')}>
            {(props) => (
              <select {...props} name="color" defaultValue="forest">
                {CATEGORY_COLORS.map((c) => (
                  <option key={c.token} value={c.token}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}
          </FormField>
          <FormField
            label="Budget mensile in EUR (facoltativo)"
            id={categoryErrors.fieldId('budget')}
            error={categoryErrors.errors.budget}
          >
            {(props) => (
              <input
                {...props}
                name="budget"
                inputMode="decimal"
                placeholder="Es. 350,00"
                onChange={() => categoryErrors.clearField('budget')}
              />
            )}
          </FormField>
          <label className="csv-checkbox category-rollover-check">
            <input type="checkbox" name="rollover" />
            <span>Riporta saldo al mese successivo</span>
          </label>
          <div className="form-submit-slot">
            <button className="connect" disabled={busy}>
              Crea categoria
            </button>
          </div>
        </form>

        {categories.length > 0 && (
          <ScrollableTableRegion aria-label="Tabella categorie e budget mensili">
            <table className="csv-table">
              <thead>
                <tr>
                  <th scope="col">Categoria</th>
                  <th scope="col" className="num">
                    Budget mensile
                  </th>
                  <th scope="col">Riporto</th>
                  <th scope="col">Azioni</th>
                </tr>
              </thead>
              <tbody>
                {categories.map((cat) => {
                  const budget = budgetByCategory.get(cat.id)
                  const isEditing = editingCategoryId === cat.id
                  if (isEditing) {
                    return (
                      <tr key={cat.id} className="editing-row">
                        <td>
                          <div className="inline-edit-group">
                            <FormField
                              compact
                              hideLabel
                              label="Nuovo nome categoria"
                              id={editCategoryErrors.fieldId('name')}
                              error={editCategoryErrors.errors.name}
                            >
                              {(props) => (
                                <input
                                  {...props}
                                  type="text"
                                  value={editName}
                                  maxLength={60}
                                  onChange={(e) => {
                                    setEditName(e.target.value)
                                    editCategoryErrors.clearField('name')
                                  }}
                                />
                              )}
                            </FormField>
                            <FormField
                              compact
                              hideLabel
                              label="Colore categoria"
                              id={editCategoryErrors.fieldId('color')}
                            >
                              {(props) => (
                                <select
                                  {...props}
                                  value={editColor}
                                  onChange={(e) => {
                                    if (isValidCategoryColor(e.target.value))
                                      setEditColor(e.target.value)
                                  }}
                                >
                                  {CATEGORY_COLORS.map((c) => (
                                    <option key={c.token} value={c.token}>
                                      {c.label}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </FormField>
                          </div>
                        </td>
                        <td className="num">
                          <FormField
                            compact
                            hideLabel
                            label={`Budget mensile in EUR per ${cat.name}`}
                            id={editCategoryErrors.fieldId('budget')}
                            error={editCategoryErrors.errors.budget}
                          >
                            {(props) => (
                              <input
                                {...props}
                                type="text"
                                className="inline-budget-input"
                                inputMode="decimal"
                                placeholder="Nessuno"
                                value={editBudget}
                                onChange={(e) => {
                                  setEditBudget(e.target.value)
                                  editCategoryErrors.clearField('budget')
                                }}
                              />
                            )}
                          </FormField>
                        </td>
                        <td>
                          <label className="csv-checkbox">
                            <input
                              type="checkbox"
                              checked={editRollover}
                              onChange={(e) => setEditRollover(e.target.checked)}
                            />
                            <span>Attivo</span>
                          </label>
                        </td>
                        <td>
                          <div className="row-actions">
                            <button
                              type="button"
                              className="connect small-btn"
                              disabled={busy}
                              onClick={() => void saveCategoryEdit(cat.id)}
                            >
                              Salva
                            </button>
                            <button
                              type="button"
                              className="quiet-button small-btn"
                              disabled={busy}
                              onClick={cancelEdit}
                            >
                              Annulla
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  }
                  return (
                    <tr key={cat.id}>
                      <td>
                        <CategoryBadge category={cat} />
                      </td>
                      <td className="num">{budget ? money(budget.monthlyLimitCents) : '—'}</td>
                      <td>{budget?.rollover ? 'Attivo' : 'Disattivo'}</td>
                      <td>
                        <div className="row-actions">
                          <button
                            type="button"
                            className="quiet-button small-btn"
                            disabled={busy}
                            onClick={() => startEdit(cat)}
                          >
                            Modifica
                          </button>
                          <button
                            type="button"
                            className="rollback-button small-btn"
                            disabled={busy}
                            onClick={() => {
                              void onUpdateLedger(
                                (current) => deleteCategory(current, cat.id),
                                `Categoria "${cat.name}" eliminata. I movimenti collegati sono ora senza categoria.`,
                              )
                            }}
                          >
                            Elimina
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </ScrollableTableRegion>
        )}
      </section>

      <section className="mgmt-section" aria-label="Regole automatiche beneficiario">
        <div className="mgmt-section-head">
          <div>
            <h3>Regole automatiche (parole chiave)</h3>
            <p className="csv-helper">
              Le regole vengono valutate in ordine (senza distinzione tra maiuscole e minuscole)
              durante l’anteprima CSV e su richiesta.
            </p>
          </div>
        </div>

        {categories.length === 0 ? (
          <p className="csv-helper">
            Crea almeno una categoria per configurare le regole automatiche.
          </p>
        ) : (
          <>
            <form
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                const form = event.currentTarget
                const data = new FormData(form)
                const keyword = String(data.get('keyword') ?? '').trim()
                const categoryId = String(data.get('categoryId') ?? '')
                const check = createPayeeRule(ledger, keyword, categoryId)
                if (!check.ok) {
                  const nextErrors: FieldErrors = {}
                  if (!keyword || keyword.length > 80) nextErrors.keyword = check.error
                  else nextErrors.categoryId = check.error
                  ruleErrors.setErrors(nextErrors)
                  return
                }
                ruleErrors.clearErrors()
                void onUpdateLedger((current) => {
                  const created = createPayeeRule(current, keyword, categoryId)
                  if (!created.ok) throw new Error(created.error)
                  return created.ledger
                }, `Regola "${keyword}" aggiunta.`).then(() => {
                  form.reset()
                })
              }}
            >
              <FormErrorSummary
                errors={ruleErrors.errors}
                fieldLabels={ruleFieldLabels}
                fieldId={ruleErrors.fieldId}
                submitCount={ruleErrors.submitCount}
              />
              <FormField
                label="Parola chiave nella descrizione"
                id={ruleErrors.fieldId('keyword')}
                error={ruleErrors.errors.keyword}
              >
                {(props) => (
                  <input
                    {...props}
                    name="keyword"
                    maxLength={80}
                    required
                    placeholder="Es. Esselunga, Enel, Trenitalia"
                    onChange={() => ruleErrors.clearField('keyword')}
                  />
                )}
              </FormField>
              <FormField
                label="Assegna categoria"
                id={ruleErrors.fieldId('categoryId')}
                error={ruleErrors.errors.categoryId}
              >
                {(props) => (
                  <select
                    {...props}
                    name="categoryId"
                    onChange={() => ruleErrors.clearField('categoryId')}
                  >
                    {categories.map((cat) => (
                      <option key={cat.id} value={cat.id}>
                        {cat.name}
                      </option>
                    ))}
                  </select>
                )}
              </FormField>
              <div className="form-submit-slot">
                <button className="connect" disabled={busy}>
                  Aggiungi regola
                </button>
              </div>
            </form>

            {payeeRules.length > 0 && (
              <>
                <ScrollableTableRegion aria-label="Tabella regole automatiche per parola chiave">
                  <table className="csv-table">
                    <thead>
                      <tr>
                        <th scope="col">Priorità</th>
                        <th scope="col">Parola chiave</th>
                        <th scope="col">Categoria</th>
                        <th scope="col">Azioni</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payeeRules.map((rule, index) => {
                        const targetCat = categoryMap.get(rule.categoryId)
                        return (
                          <tr key={rule.id}>
                            <td>#{index + 1}</td>
                            <td>
                              <code>{rule.keyword}</code>
                            </td>
                            <td>
                              {targetCat ? (
                                <CategoryBadge category={targetCat} />
                              ) : (
                                'Categoria rimossa'
                              )}
                            </td>
                            <td>
                              <div className="row-actions">
                                <button
                                  type="button"
                                  className="quiet-button small-btn"
                                  aria-label={`Sposta su la regola ${rule.keyword}`}
                                  disabled={busy || index === 0}
                                  onClick={() =>
                                    void onUpdateLedger(
                                      (current) => movePayeeRule(current, rule.id, 'up'),
                                      'Ordine delle regole aggiornato.',
                                    )
                                  }
                                >
                                  Su
                                </button>
                                <button
                                  type="button"
                                  className="quiet-button small-btn"
                                  aria-label={`Sposta giù la regola ${rule.keyword}`}
                                  disabled={busy || index === payeeRules.length - 1}
                                  onClick={() =>
                                    void onUpdateLedger(
                                      (current) => movePayeeRule(current, rule.id, 'down'),
                                      'Ordine delle regole aggiornato.',
                                    )
                                  }
                                >
                                  Giù
                                </button>
                                <button
                                  type="button"
                                  className="rollback-button small-btn"
                                  disabled={busy}
                                  onClick={() =>
                                    void onUpdateLedger(
                                      (current) => deletePayeeRule(current, rule.id),
                                      `Regola "${rule.keyword}" eliminata.`,
                                    )
                                  }
                                >
                                  Elimina
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </ScrollableTableRegion>

                <div className="csv-actions">
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy || uncategorizedCount === 0}
                    onClick={() => {
                      const previewResult = applyPayeeRulesToLedger(ledger)
                      if (previewResult.matchedCount === 0) {
                        void onUpdateLedger(
                          (current) => current,
                          'Nessun movimento senza categoria corrisponde alle regole salvate.',
                        )
                        return
                      }
                      void onUpdateLedger(
                        (current) =>
                          current === ledger
                            ? previewResult.ledger
                            : applyPayeeRulesToLedger(current).ledger,
                        `Regole applicate: ${previewResult.matchedCount} ${previewResult.matchedCount === 1 ? 'movimento categorizzato' : 'movimenti categorizzati'}.`,
                      )
                    }}
                  >
                    Applica regole ai movimenti senza categoria ({uncategorizedCount})
                  </button>
                </div>
              </>
            )}
          </>
        )}
      </section>
    </article>
  )
}
