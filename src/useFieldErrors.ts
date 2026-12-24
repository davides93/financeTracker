import { useCallback, useId, useState } from 'react'

export type FieldErrors = Record<string, string>

export function focusFirstInvalid(
  errors: FieldErrors,
  fieldId: (field: string) => string,
  fieldOrder?: readonly string[],
): HTMLElement | null {
  if (typeof document === 'undefined') return null
  const invalidKeys = (fieldOrder ?? Object.keys(errors)).filter((key) => Boolean(errors[key]))
  if (invalidKeys.length === 0) return null

  const elements: HTMLElement[] = []
  for (const key of invalidKeys) {
    const element = document.getElementById(fieldId(key))
    if (element) elements.push(element)
  }
  if (elements.length === 0) return null

  if (elements.length > 1 && typeof elements[0].compareDocumentPosition === 'function') {
    elements.sort((a, b) => {
      if (a === b) return 0
      const position = a.compareDocumentPosition(b)
      if (position & 4) return -1
      if (position & 2) return 1
      return 0
    })
  }

  elements[0].focus()
  return elements[0]
}

export function useFieldErrors() {
  const prefix = useId()
  const [errors, setErrorsState] = useState<FieldErrors>({})
  const [operationalError, setOperationalError] = useState('')
  const [submitCount, setSubmitCount] = useState(0)

  const fieldId = useCallback((field: string) => `${prefix}-${field}`, [prefix])

  const setErrors = useCallback((next: FieldErrors) => {
    setErrorsState(next)
    if (Object.keys(next).length > 0) {
      setSubmitCount((count) => count + 1)
    }
  }, [])

  const setFieldError = useCallback((field: string, message: string) => {
    setErrorsState({ [field]: message })
    setSubmitCount((count) => count + 1)
  }, [])

  const clearField = useCallback((field: string) => {
    setErrorsState((current) => {
      if (!Object.hasOwn(current, field)) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }, [])

  const clearErrors = useCallback(() => {
    setErrorsState({})
  }, [])

  const clearAll = useCallback(() => {
    setErrorsState({})
    setOperationalError('')
  }, [])

  const focusFirstInvalidField = useCallback(
    (nextErrors: FieldErrors, fieldOrder?: readonly string[]) =>
      focusFirstInvalid(nextErrors, fieldId, fieldOrder),
    [fieldId],
  )

  return {
    errors,
    operationalError,
    submitCount,
    fieldId,
    setErrors,
    setFieldError,
    clearField,
    clearErrors,
    setOperationalError,
    clearAll,
    focusFirstInvalid: focusFirstInvalidField,
  }
}
