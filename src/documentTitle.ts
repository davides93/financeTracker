const APP_TITLE = 'Orizzonte'

export function formatDocumentTitle(view: string, isVaultUnlocked: boolean): string {
  const normalizedView = view.trim()
  if (!normalizedView) {
    return APP_TITLE
  }
  return isVaultUnlocked
    ? `${normalizedView} - ${APP_TITLE}`
    : `${normalizedView} (Archivio bloccato) - ${APP_TITLE}`
}
