/** 控件属性读取：画布已合并 manifest 默认值，这里只做类型收窄，不做重复校验。 */
export type Props = Record<string, unknown>

export function text(props: Props, key: string, fallback = ''): string {
  const value = props[key]
  return typeof value === 'string' ? value : fallback
}

export function numberValue(props: Props, key: string, fallback: number): number {
  const value = props[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

export function booleanValue(props: Props, key: string, fallback: boolean): boolean {
  const value = props[key]
  return typeof value === 'boolean' ? value : fallback
}

export function oneOf<T extends string>(props: Props, key: string, options: readonly T[], fallback: T): T {
  const value = props[key]
  return typeof value === 'string' && (options as readonly string[]).includes(value) ? value as T : fallback
}

export function records(props: Props, key: string): Props[] {
  const value = props[key]
  if (!Array.isArray(value)) return []
  return value.filter((item): item is Props => typeof item === 'object' && item !== null && !Array.isArray(item))
}
