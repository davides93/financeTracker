import { useState } from 'react'
import { formatCents } from './formatters'
import { parseCents } from './ledgerOperations'
import type { Ledger } from './ledgerVault'

export function ExpenseOverview({ledger, save, busy}: {ledger: Ledger; save: (next: Ledger) => void; busy: boolean}) {
  const [month, setMonth] = useState(() => new Date().toLocaleDateString('sv-SE').slice(0,7))
  const totals = new Map<string, number>()
  let spent = 0
  for (const m of ledger.movements) {
    if (m.kind !== 'expense' || !m.date.startsWith(month + '-')) continue
    const name = m.category || 'Altre spese'
    totals.set(name, (totals.get(name) ?? 0) - m.cents)
    spent -= m.cents
  }
  const cap = ledger.monthlyLimits?.[month] ?? 0
  return <article className="panel investment-panel expense-overview">
    <header><h2>Budget mensile</h2><input aria-label="Mese del budget" type="month" value={month} onChange={e => setMonth(e.target.value)} /></header>
    <strong>{formatCents(spent)}</strong>
    {cap > 0 && <><p>{spent > cap ? 'Oltre il limite' : 'Disponibili'} · {formatCents(Math.abs(cap - spent))}</p>
      <progress aria-label="Budget utilizzato" value={Math.min(spent, cap)} max={cap} /></>}
    {[...totals].sort((a,b) => b[1]-a[1]).map(([name,value]) => <div key={name}><span>{name}</span><b>{formatCents(value)}</b>
      <progress aria-label={name} value={value} max={spent || 1}/></div>)}
    {!spent && <p>Nessuna spesa in questo mese. Puoi importare il CSV di Expense Tracker dai Conti.</p>}
    <form key={month} onSubmit={e => {
      e.preventDefault()
      const amount = parseCents(String(new FormData(e.currentTarget).get('limit')))
      save({...ledger, monthlyLimits: {...ledger.monthlyLimits, [month]: amount}})
    }}>
      <label>Limite in euro<input name="limit" inputMode="decimal" required pattern="[0-9]{1,9}([.,][0-9]{1,2})?" placeholder="Es. 900" defaultValue={cap ? (cap / 100).toFixed(2) : ''}/></label>
      <button disabled={busy || !month}>Salva limite</button>
    </form>
  </article>
}
