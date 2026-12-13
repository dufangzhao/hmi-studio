import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiConfigView } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AiModelPicker } from './AiModelPicker'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const config = (over: Partial<AiConfigView> = {}): AiConfigView => ({
  configured: true, baseUrl: 'https://example.test/v1', model: 'gpt-4o-mini',
  temperature: 0.2, maxToolSteps: 8, timeoutSec: 45, hasApiKey: true, apiKeyMasked: '****', ...over,
})

let renderer: ReturnType<typeof createHookRenderer>
beforeEach(() => { renderer = createHookRenderer() })
afterEach(() => {
  renderer.unmount()
  vi.restoreAllMocks()
})

type ButtonProps = {
  children?: ReactNode
  disabled?: boolean
  title?: string
  'aria-label'?: string
  'aria-selected'?: boolean
  onClick?: () => void
  onKeyDown?: (event: { key: string; preventDefault?: () => void; stopPropagation?: () => void }) => void
}
type InputProps = {
  value?: string
  'aria-label'?: string
  onChange?: (event: { target: { value: string } }) => void
  onKeyDown?: (event: { key: string; preventDefault: () => void }) => void
}

const buttonByLabel = (tree: ReactNode, label: string) =>
  findElement<ButtonProps>(tree, (element) =>
    element.type === 'button' && element.props['aria-label'] === label)

const trigger = (tree: ReactNode) =>
  findElement<ButtonProps>(tree, (element) =>
    element.type === 'button' && String(element.props['aria-label'] ?? '').startsWith('选择模型，当前'))

const optionByText = (tree: ReactNode, text: string) =>
  findElement<ButtonProps>(tree, (element) => {
    if (element.type !== 'button' || element.props.role !== 'option') return false
    return JSON.stringify(element.props.children).includes(text)
  })

const optionByName = (tree: ReactNode, name: string) =>
  findElement<ButtonProps>(tree, (element) =>
    element.type === 'button' && element.props.role === 'option' && element.props.title === name)

const buttonByText = (tree: ReactNode, text: string) =>
  findElement<ButtonProps>(tree, (element) =>
    element.type === 'button' && element.props.children === text)

const search = (tree: ReactNode) => findElement<InputProps>(tree, (element) =>
  element.type === 'input' && element.props['aria-label'] === '搜索模型')

async function flush(times = 12): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

function setup(props: Partial<Parameters<typeof AiModelPicker>[0]> = {}) {
  const onChange = vi.fn()
  const onOpenSettings = vi.fn()
  const draw = (over: Partial<Parameters<typeof AiModelPicker>[0]> = {}) => renderer.render(() => AiModelPicker({
    config: config(), value: null, onChange, onOpenSettings, ...props, ...over,
  }) as ReactNode)
  return { onChange, onOpenSettings, draw, tree: draw() }
}

describe('AiModelPicker', () => {
  it('loads models on demand with only the effective baseUrl and non-secret settings', async () => {
    const list = vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['gpt-4o-mini', 'gpt-4.1'] })
    const { onChange, onOpenSettings, draw } = setup()
    let tree = draw()
    expect(trigger(tree)!.props['aria-label']).toBe('选择模型，当前 gpt-4o-mini')

    trigger(tree)!.props.onClick!()
    await flush()
    tree = draw()
    expect(list).toHaveBeenCalledTimes(1)
    expect(list.mock.calls[0][0]).toEqual({ baseUrl: 'https://example.test/v1', timeoutSec: 45 })
    expect(JSON.stringify(list.mock.calls[0][0])).not.toContain('apiKey')
    expect(JSON.stringify(list.mock.calls[0][0])).not.toContain('****')
    expect(optionByName(tree, 'gpt-4o-mini')).toBeDefined()
    expect(optionByName(tree, 'gpt-4.1')!.props.title).toBe('gpt-4.1')

    optionByName(tree, 'gpt-4.1')!.props.onClick!()
    expect(onChange).toHaveBeenCalledExactlyOnceWith('gpt-4.1')
    expect(onOpenSettings).not.toHaveBeenCalled()
  })

  it('selects with Enter in search and lets Esc close only the menu', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['gpt-4o-mini', 'gpt-4.1'] })
    const { onChange, onOpenSettings, draw } = setup()
    let tree = draw()
    trigger(tree)!.props.onClick!()
    await flush()
    tree = draw()

    const prevent = vi.fn()
    search(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault: prevent })
    expect(prevent).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledExactlyOnceWith('gpt-4o-mini')

    // 再开一次，Esc 只收起列表，不触发选择或设置。
    tree = draw()
    trigger(tree)!.props.onClick!()
    await flush()
    tree = draw()
    const stop = vi.fn()
    const root = findElement<{ onKeyDown?: (event: { key: string; preventDefault: () => void; stopPropagation: () => void }) => void }>(
      tree, (element) => element.props.className === 'hmi-ai-model')
    root!.props.onKeyDown!({ key: 'Escape', preventDefault: vi.fn(), stopPropagation: stop })
    tree = draw()
    expect(findElement(tree, (element) => element.props.role === 'dialog')).toBeUndefined()
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(onOpenSettings).not.toHaveBeenCalled()
    expect(stop).toHaveBeenCalled()
  })

  it('opens model settings directly when no connection is configured', () => {
    const { tree, onOpenSettings } = setup({ config: config({ configured: false }) })
    const button = trigger(tree)!
    expect(button.props['aria-label']).toBe('选择模型，当前 配置模型')
    button.props.onClick!()
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('keeps the default-model choice distinct from an explicit temporary model', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['gpt-4o-mini'] })
    const { onChange, draw } = setup()
    let tree = draw()
    trigger(tree)!.props.onClick!()
    await flush()
    tree = draw()
    const defaultOption = optionByText(tree, '默认模型')!
    expect(defaultOption.props['aria-selected']).toBe(true)
    expect(JSON.stringify(defaultOption.props.children)).toContain('gpt-4o-mini')
    defaultOption.props.onClick!()
    expect(onChange).toHaveBeenCalledExactlyOnceWith(null)

    // 重新打开并传入显式选择，列表应标记该模型而不是默认项。
    tree = draw({ value: 'gpt-4o-mini' })
    trigger(tree)!.props.onClick!()
    await flush()
    tree = draw({ value: 'gpt-4o-mini' })
    expect(optionByName(tree, 'gpt-4o-mini')!.props['aria-selected']).toBe(true)
    expect(optionByText(tree, '默认模型')!.props['aria-selected']).toBe(false)
  })

  it('shows a safe error, retries, and offers the settings fallback', async () => {
    const list = vi.spyOn(apiClient, 'listAiModels')
      .mockRejectedValueOnce(new HmiApiError(502, { message: 'upstream leaked sk-secret' }))
      .mockResolvedValueOnce({ models: ['recovered-model'] })
    let { tree, onOpenSettings, draw } = setup()
    trigger(tree)!.props.onClick!()
    await flush()
    tree = draw()
    const markup = JSON.stringify(tree)
    expect(markup).toContain('无法从模型服务获取列表')
    expect(markup).not.toContain('sk-secret')

    buttonByText(tree, '重试')!.props.onClick!()
    await flush()
    tree = draw()
    expect(list).toHaveBeenCalledTimes(2)
    expect(optionByName(tree, 'recovered-model')).toBeDefined()

    findElement<ButtonProps>(tree, (element) =>
      element.type === 'button' && JSON.stringify(element.props.children).includes('进入模型设置'))!
      .props.onClick!()
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('does not fetch while settings are open and disables the trigger', () => {
    const list = vi.spyOn(apiClient, 'listAiModels')
    const { tree } = setup({ settingsOpen: true })
    expect(trigger(tree)!.props.disabled).toBe(true)
    expect(list).not.toHaveBeenCalled()
  })
})
