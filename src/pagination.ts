import { useState } from 'react'

export const DEFAULT_PAGE_SIZE = 100

export type PaginationSlice<T> = {
  items: T[]
  shown: number
  total: number
  hasMore: boolean
  remaining: number
}

export function paginateItems<T>(items: readonly T[], visibleCount: number): PaginationSlice<T> {
  const safeCount = Math.max(0, Math.floor(visibleCount))
  const shown = Math.min(items.length, safeCount)
  const remaining = items.length - shown
  return {
    items: items.slice(0, shown),
    shown,
    total: items.length,
    hasMore: remaining > 0,
    remaining,
  }
}

export function nextVisibleCount(current: number, total: number, step = DEFAULT_PAGE_SIZE): number {
  return Math.min(total, Math.max(0, Math.floor(current)) + step)
}

export function useIncrementalPagination(
  resetKey: unknown,
  pageSize = DEFAULT_PAGE_SIZE,
  step = pageSize,
) {
  const [state, setState] = useState({ resetKey, visibleCount: pageSize })
  const visibleCount = Object.is(state.resetKey, resetKey) ? state.visibleCount : pageSize
  if (!Object.is(state.resetKey, resetKey)) {
    setState({ resetKey, visibleCount: pageSize })
  }
  function showMore(total: number) {
    setState((current) => {
      const base = Object.is(current.resetKey, resetKey) ? current.visibleCount : pageSize
      return { resetKey, visibleCount: nextVisibleCount(base, total, step) }
    })
  }
  function reset() {
    setState({ resetKey, visibleCount: pageSize })
  }
  return { visibleCount, showMore, reset }
}
