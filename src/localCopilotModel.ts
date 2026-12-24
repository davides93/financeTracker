export const MAX_COPILOT_MOVEMENTS = 12
export const MAX_COPILOT_CONTEXT_CHARS = 5_000
export const COPILOT_PROBE_TIMEOUT_MS = 1_000

export interface PreparedCopilotContext {
  context: string
  truncated: boolean
  scopeNotice: string
}

export async function probeLocalCopilotAvailability({
  nativeStorage,
  fetchImpl = globalThis.fetch,
  timeoutMs = COPILOT_PROBE_TIMEOUT_MS,
}: {
  nativeStorage: boolean
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): Promise<boolean> {
  if (nativeStorage || typeof fetchImpl !== 'function') return false
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetchImpl('/api/local-copilot', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (response.status !== 200) return false
    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().includes('application/json')) return false
    const payload = (await response.json()) as { status?: unknown }
    return payload?.status === 'ok'
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export function formatLedgerCopilotScope({
  page,
  totalMovements,
  accountCount,
  spaceCount,
}: {
  page: string
  totalMovements: number
  accountCount: number
  spaceCount: number
}): string {
  if (page === 'Condivisi') {
    return `Contesto: ${spaceCount} ${spaceCount === 1 ? 'spazio condiviso' : 'spazi condivisi'}`
  }
  if (page === 'Conti') {
    return `Contesto: ${accountCount} ${accountCount === 1 ? 'conto' : 'conti'}`
  }
  if (totalMovements > MAX_COPILOT_MOVEMENTS) {
    return `Contesto: ultimi ${MAX_COPILOT_MOVEMENTS} movimenti (su ${totalMovements})`
  }
  if (totalMovements > 0) {
    return `Contesto: ${totalMovements} ${totalMovements === 1 ? 'movimento' : 'movimenti'} (fino a ${MAX_COPILOT_MOVEMENTS})`
  }
  return `Contesto: ultimi ${MAX_COPILOT_MOVEMENTS} movimenti`
}

export function formatPortfolioCopilotScope({
  showForecast,
  accountCount,
  scenarioLabel,
  hasReport,
}: {
  showForecast: boolean
  accountCount: number
  scenarioLabel?: string
  hasReport: boolean
}): string {
  if (!hasReport) return 'Contesto: nessun rapporto caricato'
  const scenarioPart = scenarioLabel ? `scenario ${scenarioLabel}` : 'scenario selezionato'
  if (showForecast) return `Contesto: ${scenarioPart}`
  return `Contesto: ${accountCount} ${accountCount === 1 ? 'conto investimento' : 'conti investimento'} e ${scenarioPart}`
}

export function prepareCopilotContext(
  rawContext: string,
  scopeLabel: string,
): PreparedCopilotContext {
  const truncated = rawContext.length > MAX_COPILOT_CONTEXT_CHARS
  const context = truncated ? rawContext.slice(0, MAX_COPILOT_CONTEXT_CHARS) : rawContext
  const limitLabel = 'limite 5.000 caratteri'
  const scopeNotice = truncated
    ? `${scopeLabel} · testo ridotto a 5.000 caratteri`
    : `${scopeLabel} · ${limitLabel}`
  return { context, truncated, scopeNotice }
}
