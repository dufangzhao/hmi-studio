export const isEntryCondition = (key: string) => /^entry(?:Permit|Block)[1-8]$/.test(key)

export function entryConditions(bindings: Readonly<Record<string, string>>) {
  const permits: string[] = []
  const blocks: string[] = []
  for (const [key, id] of Object.entries(bindings)) {
    if (!isEntryCondition(key)) continue
    if (key.startsWith('entryPermit')) permits.push(id)
    else blocks.push(id)
  }
  return { permits, blocks }
}
