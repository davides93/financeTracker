import type { Key, ReactNode } from 'react'
import { DEFAULT_PAGE_SIZE, paginateItems, useIncrementalPagination } from './pagination'

export function PaginatedList<T>({
  items,
  resetKey,
  getKey,
  renderItem,
  renderHeader,
  pageSize = DEFAULT_PAGE_SIZE,
}: {
  items: readonly T[]
  resetKey: unknown
  getKey: (item: T, index: number) => Key
  renderItem: (item: T, index: number) => ReactNode
  renderHeader?: (visibleItems: readonly T[], total: number) => ReactNode
  pageSize?: number
}) {
  const { visibleCount, showMore } = useIncrementalPagination(resetKey, pageSize)
  const page = paginateItems(items, visibleCount)
  if (page.total === 0) return null
  return <>
    <p>Mostrati {page.shown} di {page.total} movimenti</p>
    {renderHeader?.(page.items, page.total)}
    <ul>{page.items.map((item, index) => <li key={getKey(item, index)}>{renderItem(item, index)}</li>)}</ul>
    {page.hasMore && <button type="button" className="quiet-button" onClick={() => showMore(page.total)}>Mostra altri</button>}
  </>
}
