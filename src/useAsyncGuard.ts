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
  const [errorState, setErrorState] = useState({ text: '', seq: 0 })
  const locked = useRef(false)
  const onStart = options?.onStart

  const clearError = useCallback(() => {
    setErrorState((prev) => ({ text: '', seq: prev.seq }))
  }, [])

  const run = useCallback(
    async (action: () => Promise<void>, runOptions?: RunAsyncOptions): Promise<boolean> => {
      if (locked.current) return false
      locked.current = true
      setBusy(true)
      setErrorState((prev) => ({ text: '', seq: prev.seq }))
      try {
        onStart?.()
        runOptions?.onStart?.()
        await action()
        return true
      } catch (err) {
        const fallback = runOptions?.fallbackError ?? defaultFallbackError
        const nextMessage = err instanceof Error ? err.message : fallback
        setErrorState((prev) => ({ text: nextMessage, seq: nextMessage ? prev.seq + 1 : prev.seq }))
        return false
      } finally {
        locked.current = false
        setBusy(false)
      }
    },
    [defaultFallbackError, onStart],
  )

  return { busy, error: errorState.text, errorSeq: errorState.seq, clearError, run }
}
