import { useEffect, useId, useMemo, useState } from 'react'
import { LiveStatus } from './LiveStatus'
import type { RefObject } from 'react'
import { prepareCopilotContext } from './localCopilotModel'
import './LocalCopilot.css'

export function LocalCopilotTrigger({
  open,
  onToggle,
  buttonRef,
}: {
  open: boolean
  onToggle: () => void
  buttonRef?: RefObject<HTMLButtonElement | null>
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      className={open ? 'quiet-button copilot-trigger active' : 'quiet-button copilot-trigger'}
      aria-pressed={open}
      onClick={onToggle}
    >
      Copilota locale
    </button>
  )
}

export function LocalCopilotDrawer({
  context,
  scopeLabel,
  onClose,
}: {
  context: string | (() => string)
  scopeLabel: string
  onClose: () => void
}) {
  const inputId = useId()
  const [question, setQuestion] = useState('')
  const [messages, setMessages] = useState<{ question: string; answer: string }[]>([])
  const [error, setError] = useState<string | null>(null)
  const [lastFailedQuestion, setLastFailedQuestion] = useState('')
  const [busy, setBusy] = useState(false)

  const prepared = useMemo(() => {
    const rawContext = typeof context === 'function' ? context() : context
    return prepareCopilotContext(rawContext, scopeLabel)
  }, [context, scopeLabel])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  async function submitQuestion(rawPrompt: string) {
    const prompt = rawPrompt.trim()
    if (!prompt || busy) return
    setBusy(true)
    setError(null)
    try {
      const latest = prepareCopilotContext(
        typeof context === 'function' ? context() : context,
        scopeLabel,
      )
      const response = await fetch('/api/local-copilot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: prompt, context: latest.context }),
      })
      let result: { status?: unknown; answer?: unknown } | null = null
      try {
        result = (await response.json()) as { status?: unknown; answer?: unknown }
      } catch {
        result = null
      }
      if (response.ok && result?.status === 'ok' && typeof result.answer === 'string') {
        const answer = result.answer
        setMessages((history) => [...history, { question: prompt, answer }])
        setQuestion('')
        setLastFailedQuestion('')
      } else {
        setLastFailedQuestion(prompt)
        setQuestion((current) => (current.trim() ? current : prompt))
        setError(
          response.status === 503 || result?.status === 'unavailable'
            ? 'Motore locale non raggiungibile.'
            : 'Modello locale non disponibile o contesto troppo grande.',
        )
      }
    } catch {
      setLastFailedQuestion(prompt)
      setQuestion((current) => (current.trim() ? current : prompt))
      setError('Motore locale non raggiungibile.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <aside className="copilot-drawer" aria-label="Copilota locale">
      <header className="copilot-header">
        <div className="copilot-header-row">
          <h2>Copilota locale</h2>
          <button
            type="button"
            className="copilot-close"
            aria-label="Chiudi Copilota locale"
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <p className="copilot-scope">{prepared.scopeNotice}</p>
      </header>
      <LiveStatus
        politeness="polite"
        visuallyHidden
        message={busy ? 'Elaborazione in corso…' : (error ?? '')}
      />
      <div className="copilot-body">
        {error && (
          <div className="copilot-error">
            <span>{error}</span>
            <button
              type="button"
              className="quiet-button"
              disabled={busy}
              onClick={() => void submitQuestion(question.trim() || lastFailedQuestion)}
            >
              Riprova
            </button>
          </div>
        )}
        <div className="copilot-messages" role="log" aria-live="polite">
          {messages.map(({ question: q, answer }, i) => (
            <div key={i} className="copilot-message">
              <p>
                <strong>{q}</strong>
              </p>
              <p>{answer}</p>
            </div>
          ))}
        </div>
      </div>
      <footer className="copilot-footer">
        <form
          className="copilot-form"
          onSubmit={(event) => {
            event.preventDefault()
            void submitQuestion(question)
          }}
        >
          <label htmlFor={inputId}>Domanda sui dati della schermata</label>
          <div className="copilot-input-row">
            <input
              id={inputId}
              name="question"
              type="text"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              maxLength={1000}
              required
            />
            <button type="submit" className="quiet-button" disabled={busy}>
              {busy ? 'Elaborazione…' : 'Chiedi'}
            </button>
          </div>
        </form>
      </footer>
    </aside>
  )
}
