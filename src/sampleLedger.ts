import type { Ledger } from './ledgerVault.ts'
import type { Report } from './portfolioReport.ts'

function buildScenarioPath(
  startYear: number,
  startMonth: number,
  years: number,
  initialEur: number,
  annualContributionEur: number,
  annualRate: number,
) {
  const path: { date: string; total_eur: number; capital_without_returns_eur: number }[] = []
  let total = initialEur
  let capital = initialEur
  const monthlyContribution = annualContributionEur / 12
  const monthlyRate = (1 + annualRate) ** (1 / 12) - 1

  for (let i = 0; i <= years * 12; i += 6) {
    const totalMonths = startMonth - 1 + i
    const year = startYear + Math.floor(totalMonths / 12)
    const month = String((totalMonths % 12) + 1).padStart(2, '0')
    path.push({
      date: `${year}-${month}-01`,
      total_eur: Math.round(total * 100) / 100,
      capital_without_returns_eur: Math.round(capital * 100) / 100,
    })
    for (let step = 0; step < 6; step++) {
      total = total * (1 + monthlyRate) + monthlyContribution
      capital += monthlyContribution
    }
  }

  return {
    path,
    final: { ...path[path.length - 1] },
  }
}

function createSamplePortfolioReport(): Report {
  const directaInitial = 18_450
  const revolutInitial = 4_200
  const totalInitial = directaInitial + revolutInitial
  const annualPac = 300 * 12 + 50 * 52

  const esempio = buildScenarioPath(2026, 12, 5, totalInitial, annualPac, 0.055)
  const favorevole = buildScenarioPath(2026, 12, 5, totalInitial, annualPac, 0.08)
  const avverso = buildScenarioPath(2026, 12, 5, totalInitial, annualPac, 0.02)
  const invariato = buildScenarioPath(2026, 12, 5, totalInitial, annualPac, 0)

  return {
    config: {
      currency: 'EUR',
      accounts: {
        directa: { initial_eur: directaInitial, as_of: '2026-12-01', monthly_eur: 300 },
        revolut: { initial_eur: revolutInitial, as_of: '2026-12-01', weekly_eur: 50 },
      },
    },
    results: {
      esempio: { ...esempio, rates: { directa: 0.055, revolut: 0.05 } },
      favorevole: { ...favorevole, rates: { directa: 0.08, revolut: 0.075 } },
      avverso: { ...avverso, rates: { directa: 0.02, revolut: 0.015 } },
      invariato: { ...invariato, rates: { directa: 0, revolut: 0 } },
    },
    audit: { snapshot_cash_difference_eur: null },
    directa_history: {
      valuations: 12,
      from: '2026-01-01',
      through: '2026-12-01',
      movements: [
        { date: '2026-12-01', description: 'PAC ETF Azionario Globale', amount: 300 },
        { date: '2026-11-01', description: 'PAC ETF Azionario Globale', amount: 300 },
        { date: '2026-10-01', description: 'PAC ETF Azionario Globale', amount: 300 },
      ],
    },
  }
}

export function createSampleLedger(): Ledger {
  return {
    accounts: [
      { id: 'sample-ing', name: 'Conto Corrente Arancio', provider: 'ING', opening: 645_000 },
      {
        id: 'sample-revolut',
        name: 'Conto Spese Quotidiane',
        provider: 'Revolut',
        opening: 128_000,
      },
      { id: 'sample-amex', name: 'Carta Spese', provider: 'American Express', opening: 0 },
    ],
    movements: [
      {
        id: 'sample-m1',
        account: 'sample-ing',
        date: '2026-11-27',
        label: 'Stipendio mensile',
        cents: 265_000,
        kind: 'income',
      },
      {
        id: 'sample-m2',
        account: 'sample-ing',
        date: '2026-12-01',
        label: 'Affitto appartamento',
        cents: -85_000,
        kind: 'expense',
      },
      {
        id: 'sample-m3',
        account: 'sample-ing',
        date: '2026-12-02',
        label: 'Giroconto spese mensili',
        cents: -40_000,
        kind: 'transfer',
      },
      {
        id: 'sample-m4',
        account: 'sample-revolut',
        date: '2026-12-02',
        label: 'Giroconto spese mensili',
        cents: 40_000,
        kind: 'transfer',
      },
      {
        id: 'sample-m5',
        account: 'sample-revolut',
        date: '2026-12-05',
        label: 'Supermercato settimanale',
        cents: -11_840,
        kind: 'expense',
      },
      {
        id: 'sample-m6',
        account: 'sample-ing',
        date: '2026-12-07',
        label: 'Bolletta luce e gas',
        cents: -13_450,
        kind: 'expense',
      },
      {
        id: 'sample-m7',
        account: 'sample-amex',
        date: '2026-12-09',
        label: 'Cena con amici',
        cents: -6_400,
        kind: 'expense',
      },
      {
        id: 'sample-m8',
        account: 'sample-revolut',
        date: '2026-12-11',
        label: 'Abbonamento trasporti',
        cents: -3_900,
        kind: 'expense',
      },
      {
        id: 'sample-m9',
        account: 'sample-revolut',
        date: '2026-12-14',
        label: 'Farmacia e spese casa',
        cents: -4_260,
        kind: 'expense',
      },
    ],
    spaces: [
      {
        id: 'sample-space-casa',
        name: 'Casa',
        member: 'Alex',
        expenses: [
          { id: 'sample-exp-1', label: 'Spesa alimentare condivisa', cents: 18_400, payer: 'me' },
          { id: 'sample-exp-2', label: 'Fibra internet', cents: 3_200, payer: 'other' },
          { id: 'sample-exp-3', label: 'Bolletta condominio', cents: 9_600, payer: 'me' },
        ],
      },
    ],
    portfolio: createSamplePortfolioReport(),
  }
}
