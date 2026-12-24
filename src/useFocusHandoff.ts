import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'

export interface UseFocusHandoffOptions {
  targetRef: RefObject<HTMLElement | null>
  fallbackRef?: RefObject<HTMLElement | null>
  ready?: boolean
  active?: boolean
  onHandled?: () => void
}

export function isFocusableTarget(element: HTMLElement | null): element is HTMLElement {
  if (!element) return false
  if ('isConnected' in element && element.isConnected === false) return false
  if (element.hidden) return false
  if ('disabled' in element && Boolean((element as HTMLButtonElement | HTMLInputElement).disabled))
    return false
  if (typeof element.hasAttribute === 'function' && element.hasAttribute('disabled')) return false
  if (
    typeof element.getAttribute === 'function' &&
    element.getAttribute('aria-disabled') === 'true'
  )
    return false
  return true
}

export function isElementInViewport(element: HTMLElement): boolean {
  if (typeof window === 'undefined' || typeof element.getBoundingClientRect !== 'function')
    return false
  const rect = element.getBoundingClientRect()
  const viewHeight = window.innerHeight || document.documentElement?.clientHeight || 0
  const viewWidth = window.innerWidth || document.documentElement?.clientWidth || 0
  if (viewHeight <= 0 || viewWidth <= 0) return false
  return rect.top >= 0 && rect.left >= 0 && rect.bottom <= viewHeight && rect.right <= viewWidth
}

export function focusTargetElement(
  primary: HTMLElement | null,
  fallback: HTMLElement | null = null,
): HTMLElement | null {
  const target = isFocusableTarget(primary)
    ? primary
    : isFocusableTarget(fallback)
      ? fallback
      : null
  if (!target) return null
  if (isElementInViewport(target)) {
    target.focus({ preventScroll: true })
  } else {
    target.focus()
  }
  return target
}

export function useFocusHandoff({
  targetRef,
  fallbackRef,
  ready = true,
  active = false,
  onHandled,
}: UseFocusHandoffOptions) {
  const [armCount, setArmCount] = useState(0)
  const armedRef = useRef(false)
  const onHandledRef = useRef(onHandled)

  useEffect(() => {
    onHandledRef.current = onHandled
  }, [onHandled])

  const arm = useCallback(() => {
    armedRef.current = true
    setArmCount((count) => count + 1)
  }, [])

  const disarm = useCallback(() => {
    armedRef.current = false
  }, [])

  useEffect(() => {
    if (!ready) return
    if (!armedRef.current && !active) return
    armedRef.current = false
    focusTargetElement(targetRef.current, fallbackRef?.current ?? null)
    onHandledRef.current?.()
  }, [ready, active, armCount, targetRef, fallbackRef])

  return { arm, disarm }
}
