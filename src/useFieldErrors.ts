import { useCallback, useId, useState } from 'react'

export type FieldErrors = Record<string, string>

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
  }
}
