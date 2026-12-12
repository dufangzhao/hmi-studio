import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiConfigView } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AiSettingsModal, describeAiConfigError } from './AiSettingsModal'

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

beforeEach(() => {
  renderer = createHookRenderer()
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
  onChange?: (event: { target: { value: string } }) => void
}
type ButtonProps = { children?: ReactNode; disabled?: boolean; onClick?: () => void; title?: string }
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
    currentTarget: unknown
  }) => void
}

function render(over: Partial<Parameters<typeof AiSettingsModal>[0]> = {}) {
  return renderer.render(() => AiSettingsModal({
    open: true, config: config(), onClose: noop, ...over,
  }) as ReactNode)
}

/** 找到第一个满足条件的 `<input>`，返回其元素（`props` 含受控值与 `onChange`）。 */
const findInput = (tree: ReactNode, match: (props: InputProps) => boolean) =>
  findElement<InputProps>(tree, (element) =>
    element.type === 'input' && match(element.props as InputProps))

const findButton = (tree: ReactNode, label: string) =>
  findElement<ButtonProps>(tree, (element) => element.type === 'button' && element.props.children === label)

const findDialog = (tree: ReactNode) =>
  findElement<DialogProps>(tree, (element) => element.type === 'dialog')

/** 把整棵元素树压平成可搜索的文本，便于断言文案出现与否。 */
function treeText(tree: ReactNode): string {
  return JSON.stringify(tree)
}

/** 让在途 promise 链（含 `.then`/`finally`）全部落地。 */
async function flush(times = 6): Promise<void> {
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

  it('masks the saved key and never prefills the password input', () => {
    const tree = render()
    const markup = treeText(tree)

    expect(markup).toContain('AI 模型配置')
    // 已存密钥只以占位徽标回显，密码框本身保持空白。
    expect(markup).toContain('hmi-ai-settings__masked')
    expect(markup).toContain('已保存密钥，留空表示保持不变')

    const password = findInput(tree, (input) => input.type === 'password')
    expect(password).toBeDefined()
    expect(password!.props.value).toBe('')
    expect(password!.props.autoComplete).toBe('off')

    // 配置值以受控输入回填。
    expect(findInput(tree, (props) => props.value === 'https://api.openai.com/v1')).toBeDefined()
    expect(findInput(tree, (props) => props.value === 'gpt-4o-mini')).toBeDefined()
    expect(findButton(tree, '测试连接')).toBeDefined()
    expect(findButton(tree, '保存配置')).toBeDefined()
  })

  it('warns that a changed baseUrl will not reuse the saved key, and clears the warning on re-entry', () => {
    let tree = render()
    expect(treeText(tree)).not.toContain('不会')

    const baseUrl = findInput(tree, (props) => props.value === 'https://api.openai.com/v1')
    baseUrl!.props.onChange!({ target: { value: 'https://api.example.com/v1' } })
    tree = render()
    const markup = treeText(tree)

    // 文案由多个文本片段组成（含 `<b>不会</b>`），逐段断言而非拼整句。
    expect(markup).toContain('接口地址已改为')
    expect(markup).toContain('https://api.example.com/v1')
    expect(markup).toContain('不会')
    expect(markup).toContain('请在此填入新密钥')
    expect(markup).toContain('未配置密钥')

    // 填入新密钥后警告消失（不再有被丢弃的旧密钥）。
    const password = findInput(tree, (props) => props.type === 'password')
    password!.props.onChange!({ target: { value: 'sk-new' } })
    tree = render()
    expect(treeText(tree)).not.toContain('接口地址已改为')
  })

  it('does not warn when only the trailing slash changes (same endpoint)', () => {
    let tree = render()
    const baseUrl = findInput(tree, (props) => props.value === 'https://api.openai.com/v1')
    baseUrl!.props.onChange!({ target: { value: 'https://api.openai.com/v1/' } })
    tree = render()
    expect(treeText(tree)).not.toContain('接口地址已改为')
  })

  it('shows the connectivity result with latency, HTTP status and message', async () => {
    const testAiConnection = vi.spyOn(apiClient, 'testAiConnection').mockResolvedValue({
      ok: true, statusCode: 200, latencyMs: 137, model: 'gpt-4o-mini', message: 'Connection successful.',
    })

    let tree = render()
    findButton(tree, '测试连接')!.props.onClick!()
    // 等待在途 promise 链（含 `finally`）全部落地后重渲染。
    await flush()
    tree = render()

    expect(testAiConnection).toHaveBeenCalledTimes(1)
    const markup = treeText(tree)
    expect(markup).toContain('连通性正常')
    expect(markup).toContain('HTTP 200')
    // 延迟由数字与单位两个文本节点组成（`137` + `" ms"`）。
    expect(markup).toContain('137')
    expect(markup).toContain(' ms')
    expect(markup).toContain('Connection successful.')
  })

  it('shows a failed connectivity result without pretending success', async () => {
    vi.spyOn(apiClient, 'testAiConnection').mockResolvedValue({
      ok: false, statusCode: 401, latencyMs: 42, model: 'gpt-4o-mini', message: 'AI provider returned HTTP 401.',
    })

    let tree = render()
    findButton(tree, '测试连接')!.props.onClick!()
    await flush()
    tree = render()

    const markup = treeText(tree)
    expect(markup).toContain('连通性失败')
    expect(markup).toContain('HTTP 401')
    expect(markup).toContain('AI provider returned HTTP 401.')
    expect(markup).not.toContain('连通性正常')
  })

  it('saves the trimmed update, including clearApiKey, and reports the masked view back', async () => {
    const saveAiConfig = vi.spyOn(apiClient, 'saveAiConfig').mockResolvedValue(config({ model: 'gpt-4o' }))
    const onSaved = vi.fn()

    let tree = render({ onSaved })
    findInput(tree, (props) => props.value === 'gpt-4o-mini')!
      .props.onChange!({ target: { value: '  gpt-4o  ' } })
    tree = render({ onSaved })
    findButton(tree, '保存配置')!.props.onClick!()
    await flush()

    expect(saveAiConfig).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o', temperature: 0.2, maxToolSteps: 8, timeoutSec: 60,
    }), expect.any(AbortSignal))
    // 未填新密钥时绝不能把空串发上去（否则会覆盖已存密钥）。
    expect(saveAiConfig.mock.calls[0][0]).not.toHaveProperty('apiKey')
    expect(onSaved).toHaveBeenCalledTimes(1)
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
    const initialConfig = config()
    let tree = render({ config: initialConfig })
    findButton(tree, '测试连接')!.props.onClick!()
    tree = render({ config: initialConfig })
    const close = findElement<ButtonProps>(tree, (element) => element.props['aria-label'] === '关闭模型配置')
    close!.props.onClick!()
    expect(test.mock.calls[0][1]?.aborted).toBe(true)
    render({ config: initialConfig, open: false })
    respond({ ok: true, model: 'old-model', statusCode: 200, latencyMs: 10, message: 'old-result' })
    await flush()
    render({ config: initialConfig })
    tree = render({ config: initialConfig })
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
    findButton(render({ onSaved, onNotify, sessionSignal: scope.signal }), '保存配置')!.props.onClick!()
    if (cause === 'unmount') renderer.unmount()
    else scope.abort()
    expect(save.mock.calls[0][1]?.aborted).toBe(true)
    respond(config({ model: 'late-save' }))
    await flush()
    expect(onSaved).not.toHaveBeenCalled()
    expect(onNotify).not.toHaveBeenCalled()
  })

  it('blocks save and test while a numeric field is out of range', () => {
    let tree = render()
    findInput(tree, (props) => props.value === '8')!.props.onChange!({ target: { value: '99' } })
    tree = render()

    expect(treeText(tree)).toContain('工具步数上限需为 1–12 的整数。')
    expect(findButton(tree, '保存配置')!.props.disabled).toBe(true)
    expect(findButton(tree, '测试连接')!.props.disabled).toBe(true)
  })

  it('rejects a non-HTTP baseUrl before calling the API', () => {
    let tree = render()
    findInput(tree, (props) => props.value === 'https://api.openai.com/v1')!
      .props.onChange!({ target: { value: 'file:///etc/passwd' } })
    tree = render()
    expect(treeText(tree)).toContain('baseUrl 必须以 http:// 或 https:// 开头。')
    expect(findButton(tree, '保存配置')!.props.disabled).toBe(true)
  })

  it('surfaces 403 as a production/insufficient-role message instead of a generic failure', () => {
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
})
