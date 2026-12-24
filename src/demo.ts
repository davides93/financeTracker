import type { Category, Ledger } from './ledgerVault'

export function demoVault() {
  const month = new Date().toLocaleDateString('sv-SE').slice(0, 7)
  const categories: Category[] = [
    { id: 'home', name: 'Casa', color: 'forest' },
    { id: 'grocery', name: 'Alimentari', color: 'sage' },
    { id: 'transport', name: 'Trasporti', color: 'slate' },
    { id: 'leisure', name: 'Tempo libero', color: 'plum' },
  ]
  const rows: [string, string, number][] = [
    ['home', 'Affitto', 72000],
    ['grocery', 'Mercato', 7245],
    ['transport', 'Abbonamento', 3900],
    ['grocery', 'Supermercato', 8350],
    ['leisure', 'Concerto', 4850],
    ['home', 'Energia', 7950],
  ]
  const ledger: Ledger = {
    accounts: [{ id: 'demo', name: 'Conto personale', provider: 'Altro', opening: 320000 }],
    spaces: [],
    categories,
    budgets: [90000, 30000, 10000, 15000].map((monthlyLimitCents, i) => ({
      categoryId: categories[i].id,
      monthlyLimitCents,
      rollover: false,
      startMonth: month,
    })),
    movements: rows.map(([categoryId, label, cents], i) => ({
      id: String(i),
      account: 'demo',
      kind: 'expense',
      cents: -cents,
      label,
      categoryId,
      date: month + '-01',
    })),
  }
  return { ledger, save: async () => {}, changePassphrase: async () => {} }
}
