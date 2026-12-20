import { useCallback, useRef, useState } from 'react'

export type AsyncGuardOptions = {
  onStart?: () => void
}

export type RunAsyncOptions = {
  fallbackError?: string
  onStart?: () => void
}

export function useAsyncGuard(
  defaultFallbackError = 'Operazione non riuscita.',
  options?: AsyncGuardOptions,
) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)
  const onStart = options?.onStart

  const clearError = useCallback(() => {
    setError('')
  }, [])

  const run = useCallback(
    async (action: () => Promise<void>, runOptions?: RunAsyncOptions): Promise<boolean> => {
      if (locked.current) return false
      locked.current = true
      setBusy(true)
      setError('')
      try {
        onStart?.()
        runOptions?.onStart?.()
        await action()
        return true
      } catch (err) {
        const fallback = runOptions?.fallbackError ?? defaultFallbackError
        setError(err instanceof Error ? err.message : fallback)
        return false
      } finally {
        locked.current = false
        setBusy(false)
      }
    },
    [defaultFallbackError, onStart],
  )

  return { busy, error, clearError, run }
}
