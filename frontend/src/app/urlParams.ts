export interface AppUrlParams {
  /** `?mode=embed` 精简嵌入态：隐藏全部 chrome，仅保留画布与 Faceplate。 */
  embed: boolean
  /** `?readonly=1` 锁定 Faceplate 写控制，并隐藏编辑入口。 */
  readonly: boolean
  /** `?screen=<id>` 首屏画面，缺省回落到 `project.defaultScreen`。 */
  screenId: string | null
  /** `?theme=<themeId>` 强制主题，供宿主 C# 软件同步皮肤。 */
  theme: string | null
}

const TRUE_FLAGS = new Set(['1', 'true', 'yes', 'on'])

export function parseAppUrlParams(search: string): AppUrlParams {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const text = (name: string): string | null => {
    const value = params.get(name)?.trim()
    return value ? value : null
  }
  return {
    embed: params.get('mode')?.trim() === 'embed',
    readonly: TRUE_FLAGS.has((params.get('readonly') ?? '').trim().toLowerCase()),
    screenId: text('screen'),
    theme: text('theme'),
  }
}
