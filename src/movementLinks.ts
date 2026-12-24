// How Spese movements relate to the shared expenses and settlements that created them.
import type { Ledger, Movement } from './ledgerVault.ts'

export type MovementLink = { type: 'expense' | 'settlement'; spaceName: string }

// A voided settlement no longer owns its movement: it can be edited like any other.
export function findMovementLink(ledger: Ledger, movementId: string): MovementLink | undefined {
  for (const space of ledger.spaces) {
    if (space.expenses.some((e) => e.linkedMovementId === movementId)) {
      return { type: 'expense', spaceName: space.name }
    }
    if ((space.settlements ?? []).some((s) => s.linkedMovementId === movementId && !s.voidedAt)) {
      return { type: 'settlement', spaceName: space.name }
    }
  }
  return undefined
}

// Same answer as findMovementLink for every movement, read once per ledger: lists look it up per row.
export function indexMovementLinks(ledger: Ledger): Map<string, MovementLink> {
  const links = new Map<string, MovementLink>()
  const add = (id: string | undefined, link: MovementLink) => {
    if (id && !links.has(id)) links.set(id, link)
  }
  for (const space of ledger.spaces) {
    for (const e of space.expenses)
      add(e.linkedMovementId, { type: 'expense', spaceName: space.name })
    for (const s of space.settlements ?? []) {
      if (!s.voidedAt) add(s.linkedMovementId, { type: 'settlement', spaceName: space.name })
    }
  }
  return links
}

export function linkedMovementMessage({ type, spaceName }: MovementLink): string {
  const what = type === 'expense' ? 'una spesa' : 'un rimborso'
  const how =
    type === 'expense'
      ? 'Modifica la spesa nello spazio; per cambiare conto eliminala insieme al movimento e registrala di nuovo.'
      : 'Annulla il regolamento nello spazio rimuovendo il movimento e registralo di nuovo.'
  return `Movimento collegato a ${what} dello spazio condiviso «${spaceName}»: importo, conto e tipo non si cambiano da Spese. ${how}`
}

// Movements the user keeps after their shared entry is gone become ordinary movements.
// A 0.00 one only carried my share of money someone else paid, so there is nothing left to keep.
export function releaseSharedMovements(
  movements: Movement[],
  ids: ReadonlySet<string>,
): Movement[] {
  return movements.flatMap((m) => {
    if (!ids.has(m.id)) return [m]
    return m.cents === 0 ? [] : [withoutShare(m)]
  })
}

export function withoutShare(movement: Movement): Movement {
  const copy = { ...movement }
  delete copy.personalExpenseCents
  return copy
}
