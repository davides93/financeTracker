import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addMonthsIso,
  deriveMonthlySavings,
  evaluateGoal,
  formatCompactEur,
  formatMonthYearIt,
  projectSavings,
  sanitizeForecastSettings,
} from '../src/forecastEngine.ts'
import type { Movement, SavingsGoal } from '../src/ledgerVault.ts'

type PythonFinal = {
  date: string
  total_eur: number
  new_contributions_eur: number
  capital_without_returns_eur: number
  growth_eur: number
  purchasing_power_eur: number
}

function runPythonProject(params: {
  startDate: string
  years: number
  initialEur: number
  monthlyContributionEur: number
  annualReturnRate: number
  inflationRate: number
}): { final: PythonFinal; path: PythonFinal[] } {
  const script = `
import json, sys
from forecasting.scenarios import project
p = json.loads(sys.argv[1])
config = {
    "start_date": p["startDate"],
    "years": p["years"],
    "inflation_assumption": p["inflationRate"],
    "accounts": {
        "cash": {
            "initial_eur": p["initialEur"],
            "monthly_eur": p["monthlyContributionEur"],
        }
    },
}
res = project(config, {"cash": p["annualReturnRate"]})
print(json.dumps({"final": res["final"], "path": res["path"]}))
`
  const stdout = execFileSync('python3', ['-c', script, JSON.stringify(params)], {
    cwd: process.cwd(),
    encoding: 'utf8',
  })
  return JSON.parse(stdout) as { final: PythonFinal; path: PythonFinal[] }
}

test('projectSavings matches forecasting/scenarios.py across compounding, inflation, leap-year, and negative-rate edge cases', () => {
  const cases = [
    {
      name: '15-year standard projection',
      startDate: '2026-04-15',
      years: 15,
      initialEur: 12000,
      monthlyContributionEur: 650,
      annualReturnRate: 0.05,
      inflationRate: 0.02,
    },
    {
      name: 'month-end Jan 31 across leap year',
      startDate: '2024-01-31',
      years: 5,
      initialEur: 5000,
      monthlyContributionEur: 300,
      annualReturnRate: 0.07,
      inflationRate: 0.025,
    },
    {
      name: 'zero return with inflation',
      startDate: '2026-01-01',
      years: 1,
      initialEur: 10000,
      monthlyContributionEur: 500,
      annualReturnRate: 0,
      inflationRate: 0.03,
    },
    {
      name: 'negative return and deflation',
      startDate: '2026-06-30',
      years: 10,
      initialEur: 25000,
      monthlyContributionEur: 200,
      annualReturnRate: -0.12,
      inflationRate: -0.01,
    },
    {
      name: '40-year max horizon with zero monthly savings',
      startDate: '2026-03-01',
      years: 40,
      initialEur: 15000,
      monthlyContributionEur: 0,
      annualReturnRate: 0.04,
      inflationRate: 0.02,
    },
  ]

  for (const tc of cases) {
    const py = runPythonProject(tc)
    const ts = projectSavings(tc)

    assert.equal(ts.path.length, py.path.length, `${tc.name}: path length mismatch`)
    assert.equal(ts.final.date, py.final.date, `${tc.name}: final date mismatch`)

    for (let i = 0; i < ts.path.length; i++) {
      assert.equal(ts.path[i].date, py.path[i].date, `${tc.name}[${i}]: date mismatch`)
      assert.ok(
        Math.abs(ts.path[i].totalEur - py.path[i].total_eur) < 1e-7,
        `${tc.name}[${i}]: totalEur mismatch (${ts.path[i].totalEur} vs ${py.path[i].total_eur})`,
      )
      assert.ok(
        Math.abs(ts.path[i].capitalWithoutReturnsEur - py.path[i].capital_without_returns_eur) <
          1e-7,
        `${tc.name}[${i}]: capitalWithoutReturnsEur mismatch`,
      )
      assert.ok(
        Math.abs(ts.path[i].purchasingPowerEur - py.path[i].purchasing_power_eur) < 1e-7,
        `${tc.name}[${i}]: purchasingPowerEur mismatch`,
      )
      assert.ok(
        Math.abs(ts.path[i].growthEur - py.path[i].growth_eur) < 1e-7,
        `${tc.name}[${i}]: growthEur mismatch`,
      )
    }
  }
})

test('addMonthsIso clamps month-end dates like Python calendar.monthrange', () => {
  assert.equal(addMonthsIso('2024-01-31', 1), '2024-02-29')
  assert.equal(addMonthsIso('2025-01-31', 1), '2025-02-28')
  assert.equal(addMonthsIso('2026-03-31', 1), '2026-04-30')
  assert.equal(addMonthsIso('2026-11-30', 2), '2027-01-30')
})

test('projectSavings rejects out-of-bounds or non-finite numeric inputs', () => {
  const valid = {
    startDate: '2026-04-01',
    years: 10,
    initialEur: 10000,
    monthlyContributionEur: 500,
    annualReturnRate: 0.05,
    inflationRate: 0.02,
  }

  assert.throws(() => projectSavings({ ...valid, years: 0 }))
  assert.throws(() => projectSavings({ ...valid, years: 41 }))
  assert.throws(() => projectSavings({ ...valid, years: 5.5 }))
  assert.throws(() => projectSavings({ ...valid, annualReturnRate: -1 }))
  assert.throws(() => projectSavings({ ...valid, annualReturnRate: -1.2 }))
  assert.throws(() => projectSavings({ ...valid, annualReturnRate: Number.NaN }))
  assert.throws(() => projectSavings({ ...valid, inflationRate: -1 }))
  assert.throws(() => projectSavings({ ...valid, inflationRate: Number.POSITIVE_INFINITY }))
  assert.throws(() => projectSavings({ ...valid, monthlyContributionEur: -10 }))
  assert.throws(() => projectSavings({ ...valid, initialEur: Number.NaN }))
  assert.throws(() => projectSavings({ ...valid, startDate: '2026-02-30' }))
})

test('deriveMonthlySavings averages recent income and expense rows while excluding transfers', () => {
  const movements: Movement[] = [
    // Older month (outside 6-month window)
    {
      id: 'm0',
      account: 'a1',
      date: '2025-08-10',
      label: 'Stipendio vecchio',
      cents: 500000,
      kind: 'income',
    },
    // 6 recent months: 2026-01 .. 2026-06
    {
      id: 'm1',
      account: 'a1',
      date: '2026-01-15',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income',
    },
    {
      id: 'm2',
      account: 'a1',
      date: '2026-01-20',
      label: 'Affitto',
      cents: -140000,
      kind: 'expense',
    },
    {
      id: 'm3',
      account: 'a1',
      date: '2026-01-22',
      label: 'Giroconto',
      cents: -50000,
      kind: 'transfer',
    },
    {
      id: 'm4',
      account: 'a2',
      date: '2026-01-22',
      label: 'Giroconto',
      cents: 50000,
      kind: 'transfer',
    },
    {
      id: 'm5',
      account: 'a1',
      date: '2026-02-15',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income',
    },
    {
      id: 'm6',
      account: 'a1',
      date: '2026-02-20',
      label: 'Spese',
      cents: -120000,
      kind: 'expense',
    },
    {
      id: 'm7',
      account: 'a1',
      date: '2026-03-15',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income',
    },
    {
      id: 'm8',
      account: 'a1',
      date: '2026-03-20',
      label: 'Spese',
      cents: -150000,
      kind: 'expense',
    },
    {
      id: 'm9',
      account: 'a1',
      date: '2026-04-15',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income',
    },
    {
      id: 'm10',
      account: 'a1',
      date: '2026-04-20',
      label: 'Spese',
      cents: -130000,
      kind: 'expense',
    },
    {
      id: 'm11',
      account: 'a1',
      date: '2026-05-15',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income',
    },
    {
      id: 'm12',
      account: 'a1',
      date: '2026-05-20',
      label: 'Spese',
      cents: -140000,
      kind: 'expense',
    },
    {
      id: 'm13',
      account: 'a1',
      date: '2026-06-15',
      label: 'Stipendio',
      cents: 200000,
      kind: 'income',
    },
    {
      id: 'm14',
      account: 'a1',
      date: '2026-06-20',
      label: 'Spese',
      cents: -130000,
      kind: 'expense',
    },
  ]
  // Monthly nets over 2026-01..2026-06: 600, 800, 500, 700, 600, 700 -> avg = 650 EUR = 65000 cents
  const result = deriveMonthlySavings(movements, 6)
  assert.equal(result.monthsCount, 6)
  assert.equal(result.rawAverageMonthlyCents, 65000)
  assert.equal(result.suggestedMonthlyCents, 65000)

  // Negative net cash flow clamps suggestedMonthlyCents to 0 while keeping raw average
  const deficit: Movement[] = [
    {
      id: 'd1',
      account: 'a1',
      date: '2026-05-10',
      label: 'Stipendio',
      cents: 100000,
      kind: 'income',
    },
    {
      id: 'd2',
      account: 'a1',
      date: '2026-05-15',
      label: 'Riparazione',
      cents: -150000,
      kind: 'expense',
    },
  ]
  const negResult = deriveMonthlySavings(deficit, 6)
  assert.equal(negResult.rawAverageMonthlyCents, -50000)
  assert.equal(negResult.suggestedMonthlyCents, 0)

  // Foreign amounts use the saved rate, accounts without a rate are skipped, shared expenses count for the personal share
  const mixed: Movement[] = [
    {
      id: 'x1',
      account: 'usd',
      date: '2026-05-10',
      label: 'Compenso',
      cents: 100000,
      kind: 'income',
    },
    {
      id: 'x2',
      account: 'gbp',
      date: '2026-05-11',
      label: 'Senza cambio',
      cents: 700000,
      kind: 'income',
    },
    {
      id: 'x3',
      account: 'eur',
      date: '2026-05-12',
      label: 'Cena divisa',
      cents: -10000,
      kind: 'expense',
      personalExpenseCents: 5000,
    },
  ]
  const mixedResult = deriveMonthlySavings(mixed, 6, {
    accounts: [
      { id: 'usd', name: 'USD', provider: 'Altro', opening: 0, currency: 'USD' },
      { id: 'gbp', name: 'GBP', provider: 'Altro', opening: 0, currency: 'GBP' },
      { id: 'eur', name: 'EUR', provider: 'Altro', opening: 0 },
    ],
    fxRatesToEur: { USD: { rate: 0.9, updatedAt: '2026-05-01' } },
  })
  assert.equal(mixedResult.rawAverageMonthlyCents, 85000)

  // Empty movements
  const empty = deriveMonthlySavings([], 6)
  assert.deepEqual(empty, { suggestedMonthlyCents: 0, rawAverageMonthlyCents: 0, monthsCount: 0 })
})

test('evaluateGoal computes progress, attainment date, extended horizon, and unreachable cases', () => {
  const projection = projectSavings({
    startDate: '2026-01-01',
    years: 5,
    initialEur: 12000,
    monthlyContributionEur: 500,
    annualReturnRate: 0.04,
    inflationRate: 0.02,
  })

  const alreadyReached: SavingsGoal = {
    id: 'g0',
    title: 'Fondo base',
    targetCents: 1000000,
    targetDate: '2027-01-01',
  }
  const eval0 = evaluateGoal(alreadyReached, {
    currentCents: 1200000,
    projection,
    annualReturnRate: 0.04,
    inflationRate: 0.02,
    monthlyContributionEur: 500,
    initialEur: 12000,
  })
  assert.equal(eval0.reached, true)
  assert.equal(eval0.progressPct, 100)
  assert.equal(eval0.onTrack, true)

  const emergencyGoal: SavingsGoal = {
    id: 'g1',
    title: 'Fondo emergenza',
    targetCents: 1500000,
    targetDate: '2027-12-31',
  }
  const eval1 = evaluateGoal(emergencyGoal, {
    currentCents: 1200000,
    projection,
    annualReturnRate: 0.04,
    inflationRate: 0.02,
    monthlyContributionEur: 500,
    initialEur: 12000,
  })
  assert.equal(eval1.reached, false)
  assert.equal(eval1.progressPct, 80)
  assert.equal(eval1.estimatedDate, '2026-07-01')
  assert.equal(eval1.onTrack, true)

  // Goal beyond 5-year active horizon but reachable within 40 years
  const houseGoal: SavingsGoal = {
    id: 'g2',
    title: 'Anticipo casa',
    targetCents: 8000000,
    targetDate: '2035-01-01',
  }
  const eval2 = evaluateGoal(houseGoal, {
    currentCents: 1200000,
    projection,
    annualReturnRate: 0.04,
    inflationRate: 0.02,
    monthlyContributionEur: 500,
    initialEur: 12000,
  })
  assert.ok(eval2.estimatedDate !== null && eval2.estimatedDate > '2031-01-01')

  // Unreachable goal with 0 return and 0 monthly contribution
  const zeroProj = projectSavings({
    startDate: '2026-01-01',
    years: 5,
    initialEur: 1000,
    monthlyContributionEur: 0,
    annualReturnRate: 0,
    inflationRate: 0.02,
  })
  const evalUnreachable = evaluateGoal(houseGoal, {
    currentCents: 100000,
    projection: zeroProj,
    annualReturnRate: 0,
    inflationRate: 0.02,
    monthlyContributionEur: 0,
    initialEur: 1000,
  })
  assert.equal(evalUnreachable.estimatedDate, null)
  assert.equal(evalUnreachable.onTrack, false)
})

test('sanitizeForecastSettings clamps persisted settings and formats Italian labels', () => {
  const sanitized = sanitizeForecastSettings({
    capitalBase: 'cash',
    monthlySavingsCents: 45000,
    annualReturnPct: 120,
    horizonYears: 99,
    inflationPct: -150,
    showPurchasingPower: true,
  })
  assert.equal(sanitized.capitalBase, 'cash')
  assert.equal(sanitized.monthlySavingsCents, 45000)
  assert.equal(sanitized.annualReturnPct, 50)
  assert.equal(sanitized.horizonYears, 40)
  assert.equal(sanitized.inflationPct, 2)
  assert.equal(sanitized.showPurchasingPower, true)

  assert.equal(formatMonthYearIt('2027-10-01'), 'Ott 2027')
  assert.ok(formatCompactEur(148600).includes('148.600'))
})
