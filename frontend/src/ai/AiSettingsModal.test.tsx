import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiConfigView } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import {
  AiSettingsModal, describeAiConfigError, describeAiConnectionFailure, describeAiModelsError,
} from './AiSettingsModal'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const noop = () => {}

function config(over: Partial<AiConfigView> = {}): AiConfigView {
  return {
    configured: true,
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    temperature: 0.2,
    maxToolSteps: 8,
    timeoutSec: 60,
    hasApiKey: true,
    apiKeyMasked: '****',
    ...over,
  }
}

let renderer: ReturnType<typeof createHookRenderer>
/** 同一次测试内保持同一个对象，模拟 App 的稳定状态引用，避免重渲染触发配置回填。 */
let baseConfig: AiConfigView

beforeEach(() => {
  renderer = createHookRenderer()
  baseConfig = config()
  // 组件在打开时操作原生 dialog / 焦点；node 渲染只执行 hooks，最小 window 桩足够。
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
})
afterEach(() => {
  renderer.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

type InputProps = {
  value?: string
  type?: string
  autoComplete?: string
  id?: string
  placeholder?: string
  disabled?: boolean
  'aria-label'?: string
  onChange?: (event: { target: { value: string } }) => void
  onKeyDown?: (event: {
    key: string
    preventDefault: () => void
    currentTarget?: unknown
  }) => void
}
type ButtonProps = {
  children?: ReactNode
  disabled?: boolean
  onClick?: () => void
  title?: string
  role?: string
  'aria-label'?: string
  'aria-expanded'?: boolean
  'aria-controls'?: string
  'aria-selected'?: boolean
}
type DialogProps = {
  role?: string
  tabIndex?: number
  'aria-modal'?: string
  onCancel?: (event: { preventDefault: () => void; stopPropagation: () => void }) => void
  onMouseDown?: (event: { target: unknown; currentTarget: unknown; preventDefault: () => void }) => void
  onKeyDown?: (event: {
    key: string
    shiftKey?: boolean
    preventDefault: () => void
    stopPropagation?: () => void
    currentTarget: unknown
  }) => void
}

function render(over: Partial<Parameters<typeof AiSettingsModal>[0]> = {}) {
  return renderer.render(() => AiSettingsModal({
    open: true, config: baseConfig, onClose: noop, ...over,
  }) as ReactNode)
}

/** 把元素树压平成可搜索文本，便于断言文案出现与否。 */
function treeText(tree: ReactNode): string {
  return JSON.stringify(tree)
}

function nodeText(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (typeof node === 'object' && 'props' in (node as { props: { children?: unknown } })) {
    return nodeText((node as { props: { children?: unknown } }).props.children)
  }
  return ''
}

function findAllElements<P>(
  tree: ReactNode, matches: (element: ReactElement) => boolean,
): ReactElement<P>[] {
  if (Array.isArray(tree)) return tree.flatMap((child) => findAllElements<P>(child, matches))
  if (!tree || typeof tree !== 'object' || !('props' in tree)) return []
  const element = tree as ReactElement
  const rest = findAllElements<P>(element.props.children, matches)
  return matches(element) ? [element as ReactElement<P>, ...rest] : rest
}

/** 找到第一个满足条件的 `<input>`，返回其元素（`props` 含受控值与 `onChange`）。 */
const findInput = (tree: ReactNode, match: (props: InputProps) => boolean) =>
  findElement<InputProps>(tree, (element) =>
    element.type === 'input' && match(element.props as InputProps))

const findButton = (tree: ReactNode, label: string) =>
  findElement<ButtonProps>(tree, (element) =>
    element.type === 'button' && nodeText((element.props as ButtonProps).children).trim() === label)

const findDialog = (tree: ReactNode) =>
  findElement<DialogProps>(tree, (element) => element.type === 'dialog')

const modelOptions = (tree: ReactNode) =>
  findAllElements<ButtonProps>(tree, (element) =>
    element.type === 'button' && (element.props as ButtonProps).role === 'option')

const modelNames = (tree: ReactNode) =>
  modelOptions(tree).map((option) => nodeText((option.props as ButtonProps).children).trim())

/** 让在途 promise 链（含 `.then`/`.finally`）全部落地。 */
async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

describe('AiSettingsModal', () => {
  it('renders nothing when closed', () => {
    const tree = renderer.render(() => AiSettingsModal({ open: false, onClose: noop }) as ReactNode)
    expect(tree).toBeNull()
  })

  it('uses a native modal dialog and closes on cancel or backdrop, not on an inner click', () => {
    const onClose = vi.fn()
    const tree = render({ onClose })
    const dialog = findDialog(tree)!

    expect(dialog.type).toBe('dialog')
    expect(dialog.props.role).toBe('dialog')
    expect(dialog.props['aria-modal']).toBe('true')
    expect(dialog.props.tabIndex).toBe(-1)

    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    dialog.props.onCancel!({ preventDefault, stopPropagation })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)

    onClose.mockClear()
    preventDefault.mockClear()
    const backdrop = {}
    dialog.props.onMouseDown!({ target: backdrop, currentTarget: backdrop, preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    dialog.props.onMouseDown!({ target: {}, currentTarget: backdrop, preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('wraps Shift+Tab from the first control to the last and Tab from the last to the first', () => {
    const dialog = findDialog(render())!
    const control = (name: string) => ({
      name,
      focus: vi.fn(),
      getAttribute: () => null,
      hasAttribute: () => false,
      getClientRects: () => [{ width: 1, height: 1 }],
      closest: () => null,
    })
    const first = control('first')
    const last = control('last')
    const currentTarget = {
      querySelectorAll: () => [first, last],
      contains: (node: unknown) => node === first || node === last,
      focus: vi.fn(),
    }
    const fakeDocument: { activeElement: unknown } = { activeElement: first }
    vi.stubGlobal('document', fakeDocument)

    const shiftTab = vi.fn()
    dialog.props.onKeyDown!({
      key: 'Tab', shiftKey: true, preventDefault: shiftTab, currentTarget,
    })
    expect(shiftTab).toHaveBeenCalledTimes(1)
    expect(last.focus).toHaveBeenCalledTimes(1)

    fakeDocument.activeElement = last
    const tab = vi.fn()
    dialog.props.onKeyDown!({
      key: 'Tab', shiftKey: false, preventDefault: tab, currentTarget,
    })
    expect(tab).toHaveBeenCalledTimes(1)
    expect(first.focus).toHaveBeenCalledTimes(1)
  })

  it('keeps the first screen simple: no English field names, paths or storage explanations', () => {
    const markup = treeText(render())

    expect(markup).toContain('模型设置')
    expect(markup).toContain('接口地址')
    expect(markup).toContain('API 密钥')
    expect(markup).toContain('模型')
    expect(markup).not.toContain('baseUrl')
    expect(markup).not.toContain('temperature（')
    expect(markup).not.toContain('.hmi-runtime')
    expect(markup).not.toContain('localStorage')
    expect(markup).not.toContain('清除已保存密钥')
    expect(findButton(render(), '保存')).toBeDefined()
    expect(findButton(render(), '测试连接')).toBeDefined()
  })

  it('shows the saved key as a masked state with change/remove actions, never prefilled', () => {
    const markup = treeText(render())

    expect(markup).toContain('已保存')
    expect(markup).toContain('****')
    expect(findInput(render(), (input) => input.type === 'password')).toBeUndefined()
    expect(findButton(render(), '更换')).toBeDefined()
    expect(findButton(render(), '移除')).toBeDefined()
    expect(markup).not.toContain('清除已保存密钥')
  })

  it('reveals a blank password field on 更换 and returns to the saved state on 取消更换', () => {
    let tree = render()
    findButton(tree, '更换')!.props.onClick!()
    tree = render()

    const password = findInput(tree, (input) => input.type === 'password')
    expect(password).toBeDefined()
    expect(password!.props.value).toBe('')
    expect(password!.props.autoComplete).toBe('off')
    expect(findButton(tree, '取消更换')).toBeDefined()

    findButton(tree, '取消更换')!.props.onClick!()
    tree = render()
    expect(findInput(tree, (input) => input.type === 'password')).toBeUndefined()
    expect(findButton(tree, '更换')).toBeDefined()
  })

  it('defers key removal until save and allows undoing the removal', async () => {
    const save = vi.spyOn(apiClient, 'saveAiConfig').mockResolvedValue(config({ hasApiKey: false, apiKeyMasked: null }))
    let tree = render()

    findButton(tree, '移除')!.props.onClick!()
    tree = render()
    expect(treeText(tree)).toContain('保存后将移除已保存密钥')
    expect(treeText(tree)).not.toContain('清除已保存密钥')

    findButton(tree, '保存')!.props.onClick!()
    await flush()
    expect(save.mock.calls[0][0]).toMatchObject({ clearApiKey: true })
    expect(save.mock.calls[0][0]).not.toHaveProperty('apiKey')

    tree = render()
    expect(findInput(tree, (input) => input.type === 'password')).toBeDefined()
    expect(treeText(tree)).not.toContain('保存后将移除已保存密钥')
  })

  it('undoes a pending key removal before saving', async () => {
    const save = vi.spyOn(apiClient, 'saveAiConfig').mockResolvedValue(config())
    let tree = render()

    findButton(tree, '移除')!.props.onClick!()
    tree = render()
    findButton(tree, '撤销')!.props.onClick!()
    tree = render()
    expect(treeText(tree)).toContain('已保存')
    expect(treeText(tree)).not.toContain('保存后将移除已保存密钥')

    findButton(tree, '保存')!.props.onClick!()
    await flush()
    expect(save.mock.calls[0][0]).not.toHaveProperty('clearApiKey')
  })

  it('has no clear/remove option at all when no key is saved', () => {
    const tree = render({ config: config({ hasApiKey: false, apiKeyMasked: null }) })

    expect(findInput(tree, (input) => input.type === 'password')).toBeDefined()
    expect(findButton(tree, '更换')).toBeUndefined()
    expect(findButton(tree, '移除')).toBeUndefined()
    expect(treeText(tree)).not.toContain('清除已保存密钥')
  })

  it('saves a replacement key without the clear flag', async () => {
    const save = vi.spyOn(apiClient, 'saveAiConfig').mockResolvedValue(config())
    let tree = render()

    findButton(tree, '更换')!.props.onClick!()
    tree = render()
    findInput(tree, (input) => input.type === 'password')!
      .props.onChange!({ target: { value: 'sk-new' } })
    tree = render()
    findButton(tree, '保存')!.props.onClick!()
    await flush()

    expect(save.mock.calls[0][0]).toMatchObject({ apiKey: 'sk-new' })
    expect(save.mock.calls[0][0]).not.toHaveProperty('clearApiKey')
  })

  it('warns that a changed endpoint will not reuse the saved key, and clears the warning on re-entry', () => {
    let tree = render()
    expect(treeText(tree)).not.toContain('接口地址已更换')

    findInput(tree, (props) => props.id === 'hmi-ai-base-url')!
      .props.onChange!({ target: { value: 'https://api.example.com/v1' } })
    tree = render()
    const markup = treeText(tree)

    expect(markup).toContain('接口地址已更换')
    expect(markup).toContain('原密钥不会用于新地址')
    expect(markup).toContain('如果新服务需要密钥')

    findButton(tree, '更换')!.props.onClick!()
    tree = render()
    findInput(tree, (props) => props.type === 'password')!
      .props.onChange!({ target: { value: 'sk-new' } })
    tree = render()
    expect(treeText(tree)).not.toContain('接口地址已更换')
  })

  it('does not warn when only the trailing slash changes (same endpoint)', () => {
    let tree = render()
    findInput(tree, (props) => props.id === 'hmi-ai-base-url')!
      .props.onChange!({ target: { value: 'https://api.openai.com/v1/' } })
    tree = render()
    expect(treeText(tree)).not.toContain('接口地址已更换')
  })

  it('shows the connectivity result with latency and HTTP status', async () => {
    const testAiConnection = vi.spyOn(apiClient, 'testAiConnection').mockResolvedValue({
      ok: true, statusCode: 200, latencyMs: 137, model: 'gpt-4o-mini', message: 'Connection successful.',
    })

    let tree = render()
    findButton(tree, '测试连接')!.props.onClick!()
    await flush()
    tree = render()

    expect(testAiConnection).toHaveBeenCalledTimes(1)
    const markup = treeText(tree)
    expect(markup).toContain('连接正常')
    expect(markup).toContain('HTTP 200')
    expect(markup).toContain('137')
    expect(markup).toContain(' ms')
    expect(markup).toContain('模型服务可用。')
    // 服务商原文不回显。
    expect(markup).not.toContain('Connection successful.')
  })

  it('shows a failed connectivity result without pretending success or echoing provider text', async () => {
    vi.spyOn(apiClient, 'testAiConnection').mockResolvedValue({
      ok: false, statusCode: 401, latencyMs: 42, model: 'gpt-4o-mini', message: 'AI provider returned HTTP 401.',
    })

    let tree = render()
    findButton(tree, '测试连接')!.props.onClick!()
    await flush()
    tree = render()

    const markup = treeText(tree)
    expect(markup).toContain('连接失败')
    expect(markup).toContain('HTTP 401')
    expect(markup).toContain('密钥或权限被拒绝。')
    expect(markup).not.toContain('连接正常')
    expect(markup).not.toContain('AI provider returned HTTP 401.')
  })

  it('saves the trimmed update and reports the masked view back', async () => {
    const saveAiConfig = vi.spyOn(apiClient, 'saveAiConfig').mockResolvedValue(config({ model: 'gpt-4o' }))
    const onSaved = vi.fn()
    const onNotify = vi.fn()

    let tree = render({ onSaved, onNotify })
    findInput(tree, (props) => props.id === 'hmi-ai-model')!
      .props.onChange!({ target: { value: '  gpt-4o  ' } })
    tree = render({ onSaved, onNotify })
    findButton(tree, '保存')!.props.onClick!()
    await flush()

    expect(saveAiConfig).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', temperature: 0.2, maxToolSteps: 8, timeoutSec: 60,
    }), expect.any(AbortSignal))
    // 未填新密钥时绝不能把空串发上去（否则会覆盖已存密钥）。
    expect(saveAiConfig.mock.calls[0][0]).not.toHaveProperty('apiKey')
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onNotify).toHaveBeenCalledWith('模型设置已保存', 'success')
  })

  it('keeps the original advanced values and only shows them after expanding advanced settings', async () => {
    const custom = config({ temperature: 0.7, maxToolSteps: 4, timeoutSec: 90 })
    const save = vi.spyOn(apiClient, 'saveAiConfig').mockResolvedValue(custom)
    let tree = render({ config: custom })

    expect(findInput(tree, (props) => props.id === 'hmi-ai-temperature')).toBeUndefined()
    findButton(tree, '高级设置')!.props.onClick!()
    tree = render({ config: custom })

    expect(findInput(tree, (props) => props.id === 'hmi-ai-temperature')!.props.value).toBe('0.7')
    expect(findInput(tree, (props) => props.id === 'hmi-ai-max-steps')!.props.value).toBe('4')
    expect(findInput(tree, (props) => props.id === 'hmi-ai-timeout')!.props.value).toBe('90')

    findButton(tree, '保存')!.props.onClick!()
    await flush()
    expect(save.mock.calls[0][0]).toMatchObject({ temperature: 0.7, maxToolSteps: 4, timeoutSec: 90 })
  })

  it('keeps default advanced values when the saved config uses defaults', () => {
    let tree = render()
    findButton(tree, '高级设置')!.props.onClick!()
    tree = render()

    expect(findInput(tree, (props) => props.id === 'hmi-ai-temperature')!.props.value).toBe('0.2')
    expect(findInput(tree, (props) => props.id === 'hmi-ai-max-steps')!.props.value).toBe('8')
    expect(findInput(tree, (props) => props.id === 'hmi-ai-timeout')!.props.value).toBe('60')
  })

  it('blocks save and test while an advanced field is out of range', () => {
    let tree = render()
    findButton(tree, '高级设置')!.props.onClick!()
    tree = render()
    findInput(tree, (props) => props.id === 'hmi-ai-max-steps')!
      .props.onChange!({ target: { value: '99' } })
    tree = render()

    expect(treeText(tree)).toContain('工具调用次数请填 1 到 12 之间的整数。')
    expect(findButton(tree, '保存')!.props.disabled).toBe(true)
    expect(findButton(tree, '测试连接')!.props.disabled).toBe(true)
  })

  it('rejects a non-HTTP baseUrl before calling the API or listing models', () => {
    let tree = render()
    findInput(tree, (props) => props.id === 'hmi-ai-base-url')!
      .props.onChange!({ target: { value: 'file:///etc/passwd' } })
    tree = render()
    expect(treeText(tree)).toContain('接口地址需以 http:// 或 https:// 开头。')
    expect(findButton(tree, '保存')!.props.disabled).toBe(true)
    expect(findButton(tree, '获取模型列表')!.props.disabled).toBe(true)
  })

  it('fetches models before any model name is filled and without a saved key', async () => {
    const firstConfig = config({
      configured: false, baseUrl: 'http://127.0.0.1:11434/v1', model: null,
      hasApiKey: false, apiKeyMasked: null,
    })
    const list = vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['local-a', 'local-b'] })
    const save = vi.spyOn(apiClient, 'saveAiConfig')

    let tree = render({ config: firstConfig })
    expect(findButton(tree, '获取模型列表')!.props.disabled).toBe(false)

    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render({ config: firstConfig })

    // 只发地址与必要连接参数：不发明文密钥、不发掩码、不发模型名。
    expect(list).toHaveBeenCalledExactlyOnceWith(
      { baseUrl: 'http://127.0.0.1:11434/v1', timeoutSec: 60 },
      expect.any(AbortSignal),
    )
    expect(modelNames(tree)).toEqual(['local-a', 'local-b'])

    modelOptions(tree)[1].props.onClick!()
    tree = render({ config: firstConfig })
    expect(findInput(tree, (props) => props.id === 'hmi-ai-model')!.props.value).toBe('local-b')
    expect(save).not.toHaveBeenCalled()
  })

  it('reuses a saved key on the same endpoint without sending the mask', async () => {
    const list = vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['m1'] })

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()

    expect(list.mock.calls[0][0]).toEqual({ baseUrl: 'https://api.openai.com/v1', timeoutSec: 60 })
    expect(list.mock.calls[0][0]).not.toHaveProperty('apiKey')
    expect(JSON.stringify(list.mock.calls[0][0])).not.toContain('****')
  })

  it('omits an out-of-range timeout from the list request while it is being edited', async () => {
    const list = vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['m1'] })
    let tree = render()

    findButton(tree, '高级设置')!.props.onClick!()
    tree = render()
    findInput(tree, (props) => props.id === 'hmi-ai-timeout')!
      .props.onChange!({ target: { value: '5' } })
    tree = render()

    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    expect(list.mock.calls[0][0]).toEqual({ baseUrl: 'https://api.openai.com/v1' })
  })

  it('keeps the manual model input and explains an empty list', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: [] })
    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()

    expect(treeText(tree)).toContain('未获取到模型，可直接输入模型名称。')
    expect(modelOptions(tree)).toHaveLength(0)
    expect(findInput(tree, (props) => props.id === 'hmi-ai-model')!.props.value).toBe('gpt-4o-mini')
    // 手填路径仍可用。
    expect(findInput(tree, (props) => props.id === 'hmi-ai-model')!.props.disabled).toBe(false)
  })

  it('shows a short list failure with retry and never echoes provider text', async () => {
    const list = vi.spyOn(apiClient, 'listAiModels')
      .mockRejectedValueOnce(new HmiApiError(502, { code: 'AI_PROVIDER_ERROR', message: 'AI provider returned HTTP 401.' }))
      .mockResolvedValueOnce({ models: ['m1'] })

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()

    expect(treeText(tree)).toContain('无法从模型服务获取列表')
    expect(treeText(tree)).toContain('也可以手动输入模型名称')
    expect(treeText(tree)).not.toContain('AI provider returned HTTP 401.')
    expect(treeText(tree)).not.toContain('HMI API 请求失败')

    findButton(tree, '重试')!.props.onClick!()
    await flush()
    tree = render()
    expect(list).toHaveBeenCalledTimes(2)
    expect(modelNames(tree)).toEqual(['m1'])
  })

  it('can list and select a model even when the request body is retried after a failure', async () => {
    vi.spyOn(apiClient, 'listAiModels')
      .mockRejectedValueOnce(new HmiApiError(504, { code: 'AI_TIMEOUT' }))
      .mockResolvedValueOnce({ models: ['  spaced-model  ', 'spaced-model', ''] })

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()
    expect(treeText(tree)).toContain('获取模型列表超时，请重试。')

    findButton(tree, '重试')!.props.onClick!()
    await flush()
    tree = render()
    expect(modelNames(tree)).toEqual(['spaced-model'])
  })

  it('prevents duplicate list requests while one is in flight', async () => {
    let resolve!: (value: { models: string[] }) => void
    const list = vi.spyOn(apiClient, 'listAiModels').mockImplementation(() =>
      new Promise((done) => { resolve = done }))

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    tree = render()
    expect(findButton(tree, '获取中…')!.props.disabled).toBe(true)
    findButton(tree, '获取中…')!.props.onClick!()
    expect(list).toHaveBeenCalledTimes(1)

    resolve({ models: ['m1'] })
    await flush()
  })

  it('hides the current model value from filtering the freshly fetched models', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({
      models: ['gpt-4o-mini', 'gpt-4o', 'o3'],
    })
    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()

    // 当前模型已填 gpt-4o-mini，其它模型仍必须全部可见。
    expect(modelNames(tree)).toEqual(['gpt-4o-mini', 'gpt-4o', 'o3'])

    const search = () => findInput(tree, (props) => props['aria-label'] === '搜索模型')!
    search().props.onChange!({ target: { value: 'gpt-4o' } })
    tree = render()
    expect(modelNames(tree)).toEqual(['gpt-4o-mini', 'gpt-4o'])

    search().props.onChange!({ target: { value: 'o3' } })
    tree = render()
    expect(modelNames(tree)).toEqual(['o3'])

    search().props.onChange!({ target: { value: '' } })
    tree = render()
    expect(modelNames(tree)).toEqual(['gpt-4o-mini', 'gpt-4o', 'o3'])
  })

  it('aborts an in-flight list and ignores its stale response when the endpoint changes', async () => {
    let resolveOld!: (value: { models: string[] }) => void
    const list = vi.spyOn(apiClient, 'listAiModels')
      .mockImplementationOnce(() => new Promise((done) => { resolveOld = done }))
      .mockResolvedValueOnce({ models: ['fresh-model'] })

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    tree = render()
    const staleSignal = list.mock.calls[0][1]!

    findInput(tree, (props) => props.id === 'hmi-ai-base-url')!
      .props.onChange!({ target: { value: 'https://api.example.com/v1' } })
    expect(staleSignal.aborted).toBe(true)

    resolveOld({ models: ['stale-model'] })
    await flush()
    tree = render()
    expect(treeText(tree)).not.toContain('stale-model')
    expect(findButton(tree, '获取模型列表')!.props.disabled).toBe(false)

    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()
    expect(modelNames(tree)).toEqual(['fresh-model'])
  })

  it('aborts an in-flight list and ignores it when the key changes', async () => {
    let resolveOld!: (value: { models: string[] }) => void
    const list = vi.spyOn(apiClient, 'listAiModels')
      .mockImplementationOnce(() => new Promise((done) => { resolveOld = done }))
      .mockResolvedValueOnce({ models: ['fresh-after-key'] })

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    tree = render()
    const staleSignal = list.mock.calls[0][1]!

    findButton(tree, '更换')!.props.onClick!()
    tree = render()
    findInput(tree, (props) => props.type === 'password')!
      .props.onChange!({ target: { value: 'sk-new' } })
    expect(staleSignal.aborted).toBe(true)

    resolveOld({ models: ['stale-key-model'] })
    await flush()
    tree = render()
    expect(treeText(tree)).not.toContain('stale-key-model')

    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render()
    expect(modelNames(tree)).toEqual(['fresh-after-key'])
    expect(list.mock.calls[1][0]).toMatchObject({ apiKey: 'sk-new' })
  })

  it('discards models fetched with a replacement key when the user cancels the change', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['new-key-only'] })
    findButton(render(), '更换')!.props.onClick!()
    findInput(render(), (props) => props.type === 'password')!
      .props.onChange!({ target: { value: 'temporary-test-key' } })
    findButton(render(), '获取模型列表')!.props.onClick!()
    await flush()
    const tree = render()
    expect(modelNames(tree)).toEqual(['new-key-only'])
    findButton(tree, '取消更换')!.props.onClick!()
    expect(modelNames(render())).toEqual([])
  })

  it('aborts an in-flight list when the key is marked for removal', async () => {
    let resolveOld!: (value: { models: string[] }) => void
    const list = vi.spyOn(apiClient, 'listAiModels').mockImplementationOnce(() =>
      new Promise((done) => { resolveOld = done }))

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    tree = render()
    const staleSignal = list.mock.calls[0][1]!

    findButton(tree, '移除')!.props.onClick!()
    expect(staleSignal.aborted).toBe(true)
    resolveOld({ models: ['stale-removed-model'] })
    await flush()
    tree = render()
    expect(treeText(tree)).not.toContain('stale-removed-model')
  })

  it('closes the list before the dialog on Esc, then closes the dialog normally', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['m1'] })
    const onClose = vi.fn()
    let tree = render({ onClose })
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render({ onClose })
    expect(modelOptions(tree)).toHaveLength(1)

    const dialog = findDialog(tree)!
    const preventDefault = vi.fn()
    const stopPropagation = vi.fn()
    dialog.props.onKeyDown!({
      key: 'Escape', preventDefault, stopPropagation, currentTarget: {},
    })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()

    tree = render({ onClose })
    expect(modelOptions(tree)).toHaveLength(0)

    // 列表关闭后重新取当前 dialog：此时 Esc/取消才应关闭窗口。
    findDialog(tree)!.props.onCancel!({ preventDefault: vi.fn(), stopPropagation: vi.fn() })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('aborts a list request on close and does not show its late result after reopening', async () => {
    let respond!: (value: { models: string[] }) => void
    const list = vi.spyOn(apiClient, 'listAiModels').mockImplementation(() =>
      new Promise((done) => { respond = done }))

    let tree = render()
    findButton(tree, '获取模型列表')!.props.onClick!()
    tree = render()
    const signal = list.mock.calls[0][1]!
    findElement<ButtonProps>(tree, (element) => element.props['aria-label'] === '关闭模型设置')!
      .props.onClick!()
    expect(signal.aborted).toBe(true)

    render({ open: false })
    respond({ models: ['late-model'] })
    await flush()
    tree = render()
    expect(treeText(tree)).not.toContain('late-model')
    expect(modelOptions(tree)).toHaveLength(0)
  })

  it('discards the fetched list when the session is revoked', async () => {
    vi.spyOn(apiClient, 'listAiModels').mockResolvedValue({ models: ['m1'] })
    const scope = new AbortController()
    let tree = render({ sessionSignal: scope.signal })
    findButton(tree, '获取模型列表')!.props.onClick!()
    await flush()
    tree = render({ sessionSignal: scope.signal })
    expect(modelOptions(tree)).toHaveLength(1)

    scope.abort()
    tree = render({ sessionSignal: scope.signal })
    expect(modelOptions(tree)).toHaveLength(0)
  })

  it('aborts config reads on close and ignores a late response after reopening', async () => {
    let respond!: (view: AiConfigView) => void
    const read = vi.spyOn(apiClient, 'getAiConfig').mockImplementationOnce(() =>
      new Promise((resolve) => { respond = resolve })).mockResolvedValue(config({ model: 'current-model' }))
    render({ config: null })
    const firstSignal = read.mock.calls[0][0]!
    render({ config: null, open: false })
    expect(firstSignal.aborted).toBe(true)
    render({ config: null })
    await flush()
    respond(config({ model: 'old-model' }))
    await flush()
    const tree = render({ config: null })
    expect(findInput(tree, ({ value }) => value === 'current-model')).toBeDefined()
    expect(findInput(tree, ({ value }) => value === 'old-model')).toBeUndefined()
  })

  it('cancels a connection test on close without publishing a stale result', async () => {
    let respond!: (value: Awaited<ReturnType<typeof apiClient.testAiConnection>>) => void
    const test = vi.spyOn(apiClient, 'testAiConnection').mockImplementation(() =>
      new Promise((resolve) => { respond = resolve }))
    let tree = render()
    findButton(tree, '测试连接')!.props.onClick!()
    tree = render()
    const close = findElement<ButtonProps>(tree, (element) => element.props['aria-label'] === '关闭模型设置')
    close!.props.onClick!()
    expect(test.mock.calls[0][1]?.aborted).toBe(true)
    render({ open: false })
    respond({ ok: true, model: 'old-model', statusCode: 200, latencyMs: 10, message: 'old-result' })
    await flush()
    render()
    tree = render()
    expect(treeText(tree)).not.toContain('old-result')
    expect(findButton(tree, '测试连接')!.props.disabled).toBe(false)
  })

  it.each(['revocation', 'unmount'] as const)('aborts a save on %s before publishing its response', async (cause) => {
    let respond!: (view: AiConfigView) => void
    const save = vi.spyOn(apiClient, 'saveAiConfig').mockImplementation(() =>
      new Promise((resolve) => { respond = resolve }))
    const onSaved = vi.fn()
    const onNotify = vi.fn()
    const scope = new AbortController()
    findButton(render({ onSaved, onNotify, sessionSignal: scope.signal }), '保存')!.props.onClick!()
    if (cause === 'unmount') renderer.unmount()
    else scope.abort()
    expect(save.mock.calls[0][1]?.aborted).toBe(true)
    respond(config({ model: 'late-save' }))
    await flush()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onNotify).not.toHaveBeenCalled()
  })

  it('surfaces 403/400/502/504/401 with short Chinese messages', () => {
    expect(describeAiConfigError(new HmiApiError(403, { code: 'AI_DISABLED' }), '保存模型配置失败'))
      .toContain('AI 助手仅在 dev 模式下对工程师/管理员开放（403）')
    expect(describeAiConfigError(new HmiApiError(502, {}), '连通性测试失败'))
      .toContain('无法连接模型服务（502）')
    expect(describeAiConfigError(new HmiApiError(504, {}), '连通性测试失败'))
      .toContain('响应超时（504）')
    expect(describeAiConfigError(new HmiApiError(400, {}), '保存模型配置失败'))
      .toContain('配置不合法（400）')
    expect(describeAiConfigError(new HmiApiError(401, {}), '保存模型配置失败'))
      .toContain('登录已失效')
  })

  it('maps model-list and connection failures without provider text', () => {
    expect(describeAiModelsError(new HmiApiError(400, { code: 'INVALID_AI_REQUEST' })))
      .toContain('请求参数不正确')
    expect(describeAiModelsError(new HmiApiError(400, { code: 'INVALID_AI_CONFIG' })))
      .toContain('接口地址或连接参数不正确')
    expect(describeAiModelsError(new HmiApiError(502, { message: 'AI provider returned HTTP 418.' })))
      .toContain('无法从模型服务获取列表')
    expect(describeAiModelsError(new HmiApiError(504, {}))).toContain('获取模型列表超时')
    expect(describeAiModelsError(new HmiApiError(401, {}))).toContain('登录已失效')
    expect(describeAiModelsError(new Error('socket hang up'))).not.toContain('socket hang up')

    expect(describeAiConnectionFailure({
      ok: false, statusCode: 401, latencyMs: 1, model: null, message: 'AI provider returned HTTP 401.',
    })).toBe('密钥或权限被拒绝。')
    expect(describeAiConnectionFailure({
      ok: false, statusCode: null, latencyMs: 1, model: null, message: 'timed out',
    })).toBe('无法连接模型服务。')
  })
})
