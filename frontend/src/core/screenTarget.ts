/** Imported screen keys can include spaces. Resolve compatibility fallbacks only against the full index. */
export function screenTarget(raw: unknown): string {
  return typeof raw === 'string' && raw.trim() ? raw : ''
}

export function resolveDestination(
  entries: readonly { id: string; kind?: 'screen' | 'popup' }[] | undefined,
  raw: unknown, kind?: 'screen' | 'popup',
): string | null {
  const key = screenTarget(raw)
  if (!key) return null
  const match = entries?.find(entry => entry.id === key) ?? entries?.find(entry => entry.id === key.trim())
  return match && (!kind || (match.kind ?? 'screen') === kind) ? match.id : null
}
