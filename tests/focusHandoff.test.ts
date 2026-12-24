import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  focusTargetElement,
  isElementInViewport,
  isFocusableTarget,
} from '../src/useFocusHandoff.ts'

interface FakeElementOptions {
  disabled?: boolean
  ariaDisabled?: string | null
  hidden?: boolean
  isConnected?: boolean
  rect?: { top: number; left: number; bottom: number; right: number }
}

function makeFakeElement(options: FakeElementOptions = {}) {
  const focusCalls: Array<FocusOptions | undefined> = []
  const attrs = new Map<string, string>()
  if (options.disabled) attrs.set('disabled', '')
  if (options.ariaDisabled !== undefined && options.ariaDisabled !== null) {
    attrs.set('aria-disabled', options.ariaDisabled)
  }

  const element = {
    disabled: Boolean(options.disabled),
    hidden: Boolean(options.hidden),
    isConnected: options.isConnected ?? true,
    hasAttribute: (name: string) => attrs.has(name),
    getAttribute: (name: string) => attrs.get(name) ?? null,
    getBoundingClientRect: () => options.rect ?? { top: 20, left: 20, bottom: 60, right: 200 },
    focus: (focusOptions?: FocusOptions) => {
      focusCalls.push(focusOptions)
    },
  }

  return { element: element as unknown as HTMLElement, focusCalls }
}

function withFakeWindow<T>(width: number, height: number, fn: () => T): T {
  const prevWindow = (globalThis as { window?: unknown }).window
  ;(globalThis as { window?: unknown }).window = { innerWidth: width, innerHeight: height }
  try {
    return fn()
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  }
}

test('isFocusableTarget rejects null, disconnected, hidden, disabled, and aria-disabled elements', () => {
  assert.equal(isFocusableTarget(null), false)
  assert.equal(isFocusableTarget(makeFakeElement({ isConnected: false }).element), false)
  assert.equal(isFocusableTarget(makeFakeElement({ hidden: true }).element), false)
  assert.equal(isFocusableTarget(makeFakeElement({ disabled: true }).element), false)
  assert.equal(isFocusableTarget(makeFakeElement({ ariaDisabled: 'true' }).element), false)
  assert.equal(isFocusableTarget(makeFakeElement().element), true)
})

test('isElementInViewport detects elements inside and outside the viewport', () => {
  withFakeWindow(1280, 720, () => {
    const visible = makeFakeElement({ rect: { top: 10, left: 10, bottom: 50, right: 300 } })
    const belowFold = makeFakeElement({ rect: { top: 800, left: 10, bottom: 840, right: 300 } })
    const aboveFold = makeFakeElement({ rect: { top: -40, left: 10, bottom: -5, right: 300 } })

    assert.equal(isElementInViewport(visible.element), true)
    assert.equal(isElementInViewport(belowFold.element), false)
    assert.equal(isElementInViewport(aboveFold.element), false)
  })
})

test('focusTargetElement focuses primary element with preventScroll when inside viewport', () => {
  withFakeWindow(1280, 720, () => {
    const primary = makeFakeElement({ rect: { top: 40, left: 40, bottom: 80, right: 240 } })
    const fallback = makeFakeElement()

    const focused = focusTargetElement(primary.element, fallback.element)
    assert.equal(focused, primary.element)
    assert.deepEqual(primary.focusCalls, [{ preventScroll: true }])
    assert.deepEqual(fallback.focusCalls, [])
  })
})

test('focusTargetElement allows scroll when target is outside viewport', () => {
  withFakeWindow(1280, 720, () => {
    const primary = makeFakeElement({ rect: { top: 900, left: 40, bottom: 940, right: 240 } })

    const focused = focusTargetElement(primary.element)
    assert.equal(focused, primary.element)
    assert.deepEqual(primary.focusCalls, [undefined])
  })
})

test('focusTargetElement falls back to heading when primary button is disabled or null', () => {
  withFakeWindow(1280, 720, () => {
    const disabledButton = makeFakeElement({ disabled: true })
    const fallbackHeading = makeFakeElement({
      rect: { top: 100, left: 40, bottom: 130, right: 340 },
    })

    const focusedFromDisabled = focusTargetElement(disabledButton.element, fallbackHeading.element)
    assert.equal(focusedFromDisabled, fallbackHeading.element)
    assert.deepEqual(disabledButton.focusCalls, [])
    assert.deepEqual(fallbackHeading.focusCalls, [{ preventScroll: true }])

    const focusedFromNull = focusTargetElement(null, fallbackHeading.element)
    assert.equal(focusedFromNull, fallbackHeading.element)
    assert.equal(fallbackHeading.focusCalls.length, 2)
  })
})

test('focusTargetElement returns null when neither primary nor fallback is focusable', () => {
  const disabledButton = makeFakeElement({ disabled: true })
  const hiddenHeading = makeFakeElement({ hidden: true })
  assert.equal(focusTargetElement(disabledButton.element, hiddenHeading.element), null)
  assert.equal(disabledButton.focusCalls.length, 0)
  assert.equal(hiddenHeading.focusCalls.length, 0)
})
