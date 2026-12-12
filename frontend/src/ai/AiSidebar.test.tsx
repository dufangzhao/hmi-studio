import { useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiChatResponse, AiConfigView, ScreenJson, ScreenProposal, TagsProposal } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AiSidebar } from './AiSidebar'
import type { AiChatTurn } from './AiSidebar'
import { screenBaselineSignature } from './proposalBaseline'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '主接线', revision: 1,
  canvas: { width: 900, height: 600, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [], edges: [],
}

function config(over: Partial<AiConfigView> = {}): AiConfigView {
  return {
    configured: true, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini',
    temperature: 0.2, maxToolSteps: 8, timeoutSec: 60, hasApiKey: true, apiKeyMasked: '****', ...over,
  }
}

const screenProposal: ScreenProposal = {
  summary: '给 3AH 母线新增电流数值框', screenId: 'main', valid: true, diagnostics: [],
  baseEtag: 'rev1', fromDraft: false,
  diff: { addedNodes: ['n-a'], modifiedNodes: [], removedNodes: [], addedEdges: [], modifiedEdges: [], removedEdges: [] },
  screen,
}
const tagsProposal: TagsProposal = {
  summary: '补充点位', valid: true, diagnostics: [],
  baseEtag: 'tags1',
  diff: { addedTags: ['2AH.I'], modifiedTags: [], removedTags: [] },
  tagsCatalog: { schemaVersion: '1.0', devices: [], tags: [] },
}

function answer(over: Partial<AiChatResponse> = {}): AiChatResponse {
  return {
    reply: '已生成草案，请核对差异。',
    toolCalls: [
      { name: 'get_screen', ok: true, summary: 'Loaded screen main.' },
      { name: 'validate_screen_draft', ok: false, summary: 'HMI009 unknown endpoint.' },
    ],
    screenProposal,
    tagsProposal,
    ...over,
  }
}

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => {
  renderer = createHookRenderer()
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { search: '' } }))
})
afterEach(() => {
  renderer.unmount()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const baseline = { signature: screenBaselineSignature(screen), etag: '"rev1"' }
let latestTurns: readonly AiChatTurn[]
function render(over: Partial<Parameters<typeof AiSidebar>[0]> = {}) {
  return renderer.render(() => {
    const [turns, setTurns] = useState<readonly AiChatTurn[]>([])
    latestTurns = turns
    return AiSidebar({
      variant: 'drawer', config: config(), activeScreenId: 'main',
      readRequestScreen: () => ({ screen, etag: baseline.etag }),
      currentBaseline: baseline, tagsEtag: '"tags1"', turns, setTurns,
      onClose: noop, onOpenSettings: noop, onApplyScreen: noop, onApplyTags: noop, ...over,
    }) as ReactNode
  })
}

type ButtonProps = { children?: ReactNode; disabled?: boolean; onClick?: () => void; title?: string }
type TextareaProps = {
  value?: string
  disabled?: boolean
  onChange?: (event: { target: { value: string } }) => void
  onKeyDown?: (event: { key: string; ctrlKey?: boolean; preventDefault: () => void }) => void
}

const text = (tree: ReactNode) => JSON.stringify(tree)

/**
 * 把元素树中未渲染的函数组件（`ProposalDiffCard` 等）就地展开。
 *
 * 无 DOM 环境无法依赖真实渲染器，但提案卡是无 hooks 的纯组件，
 * 展开后可正常断言其按钮与文案。
 */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand)
  if (!node || typeof node !== 'object' || !('props' in (node as object)) || !('type' in (node as object))) {
    return node
  }
  const element = node as ReactElement<Record<string, unknown>>
  const type = element.type
  if (typeof type === 'function') {
    const rendered = (type as (props: unknown) => ReactNode)(element.props)
    return expand(rendered)
  }
  const children = element.props.children as ReactNode
  if (children === undefined) return element
  return { ...element, props: { ...element.props, children: expand(children) } }
}

/** 展开后的可搜索元素树：文案与按钮都按最终结构断言。 */
const full = (tree: ReactNode) => text(expand(tree))

const findButton = (tree: ReactNode, label: string) =>
  findElement<ButtonProps>(expand(tree), (element) =>
    element.type === 'button' && element.props.children === label)

const findButtonByLabel = (tree: ReactNode, label: string) =>
  findElement<ButtonProps>(expand(tree), (element) =>
    element.type === 'button' && (element.props as { 'aria-label'?: string })['aria-label'] === label)

const textarea = (tree: ReactNode) => findElement<TextareaProps>(tree, (element) => element.type === 'textarea')

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

describe('AiSidebar', () => {
  it('renders the model status capsule and header actions', () => {
    const markup = text(render())
    expect(markup).toContain('AI 助手')
    expect(markup).toContain('gpt-4o-mini')
    expect(findButtonByLabel(render(), '模型设置')).toBeDefined()
    expect(findButtonByLabel(render(), '清空对话')).toBeDefined()
    // 运行态抽屉显示关闭按钮；编辑态面板不显示。
    expect(findButtonByLabel(render(), '关闭 AI 助手')).toBeDefined()
    expect(findButtonByLabel(render({ variant: 'panel' }), '关闭 AI 助手')).toBeUndefined()
  })

  it('shows the live selected-node context in edit mode and an explicit empty state', () => {
    const selected = render({
      variant: 'panel', selectedNodeId: 'n-1',
      selectedNode: { id: 'n-1', name: 'G5.1QF', widgetName: '断路器 (QF)' },
    })
    expect(text(selected)).toContain('当前选中')
    expect(text(selected)).toContain('G5.1QF')
    expect(text(selected)).toContain('n-1')
    expect(text(selected)).toContain('断路器 (QF)')

    // 选中变化时，上下文条跟随渲染最新节点的名称与 ID。
    const next = render({
      variant: 'panel', selectedNodeId: 'n-2',
      selectedNode: { id: 'n-2', name: 'T02 试验变', widgetName: '双绕组变压器' },
    })
    expect(text(next)).toContain('T02 试验变')
    expect(text(next)).not.toContain('G5.1QF')

    const empty = render({ variant: 'panel', selectedNodeId: null, selectedNode: null })
    expect(text(empty)).toContain('未选中元素')
    expect(text(empty)).toContain('在画布上选择节点后实时加入上下文')
  })

  it('never shows a stale edit selection in the run-mode drawer', () => {
    const markup = text(render({
      variant: 'drawer', selectedNodeId: 'n-1',
      selectedNode: { id: 'n-1', name: 'G5.1QF', widgetName: '断路器 (QF)' },
    }))
    expect(markup).not.toContain('当前选中')
    expect(markup).not.toContain('G5.1QF')
    expect(markup).not.toContain('n-1')
  })

  it('prompts to configure the model when nothing is configured', () => {
    const tree = render({ config: { ...config(), configured: false, hasApiKey: false, apiKeyMasked: null } })
    const markup = text(tree)
    expect(markup).toContain('未配置模型')
    expect(markup).toContain('配置模型接口后即可发起对话')
    expect(findButton(tree, '立即配置')).toBeDefined()
    // 未配置时快捷提示与发送均被禁用。
    expect(findButton(tree, '给 3AH 母线新增电流数值框')!.props.disabled).toBe(true)
    expect(findButton(tree, '发送')!.props.disabled).toBe(true)
  })

  it('sends with Ctrl+Enter, attaching the draft and selected node in edit mode', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render({
      variant: 'panel', selectedNodeId: 'n-1',
    })
    const input = textarea(tree)!
    input.props.onChange!({ target: { value: '给 3AH 母线新增电流数值框' } })
    tree = render({ variant: 'panel', selectedNodeId: 'n-1' })
    const preventDefault = vi.fn()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', ctrlKey: true, preventDefault })
    expect(preventDefault).toHaveBeenCalled()
    await flush()

    expect(chatWithAi).toHaveBeenCalledTimes(1)
    const [request, signal] = chatWithAi.mock.calls[0]
    expect(request).toMatchObject({
      screenId: 'main',
      selectedNodeId: 'n-1',
      currentDraftScreen: screen,
      messages: [{ role: 'user', content: '给 3AH 母线新增电流数值框' }],
    })
    expect(signal).toBeInstanceOf(AbortSignal)
  })

  it('never sends the local draft from run mode', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render({ variant: 'drawer', selectedNodeId: 'n-1' })
    textarea(tree)!.props.onChange!({ target: { value: '检查当前画面诊断错误' } })
    tree = render({ variant: 'drawer', selectedNodeId: 'n-1' })
    findButton(tree, '发送')!.props.onClick!()
    await flush()

    const [request] = chatWithAi.mock.calls[0]
    expect(request).toMatchObject({ screenId: 'main' })
    expect(request).not.toHaveProperty('currentDraftScreen')
    expect(request).not.toHaveProperty('selectedNodeId')
  })

  it('blocks Ctrl+Enter, the send button and quick prompts while model settings are open', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render({ settingsOpen: true })
    textarea(tree)!.props.onChange!({ target: { value: '设置打开时不应发送' } })
    tree = render({ settingsOpen: true })

    const preventDefault = vi.fn()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', ctrlKey: true, preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    // 直接调用已禁用按钮的 onClick，验证事件入口本身也有保护，而不只依赖 disabled。
    findButton(tree, '发送')!.props.onClick!()
    findButton(tree, '给 3AH 母线新增电流数值框')!.props.onClick!()
    await flush()

    expect(chatWithAi).not.toHaveBeenCalled()
    expect(findButton(tree, '发送')!.props.disabled).toBe(true)
    expect(findButton(tree, '给 3AH 母线新增电流数值框')!.props.disabled).toBe(true)
    expect(textarea(tree)!.props.disabled).toBe(true)
  })

  it('keeps an in-flight turn alive while settings are open and allows a deliberate send after close', async () => {
    let respond!: (value: AiChatResponse) => void
    let calls = 0
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockImplementation((_request, signal) => {
      calls += 1
      if (calls > 1) return Promise.resolve(answer())
      return new Promise<AiChatResponse>((resolve, reject) => {
        respond = resolve
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      })
    })

    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '第一问' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    tree = render()
    const signal = chatWithAi.mock.calls[0][1]!

    // 打开设置：只冻结新发送，不把模态当登出，也不取消在途请求。
    render({ settingsOpen: true })
    await flush()
    tree = render({ settingsOpen: true })
    expect(signal.aborted).toBe(false)
    expect(latestTurns).toHaveLength(1)
    expect(text(tree)).toContain('第一问')
    expect(text(tree)).toContain('正在生成草案…')

    // 关闭设置后恢复发送，明确发起一次新消息。
    render({ settingsOpen: false })
    await flush()
    respond(answer())
    await flush()
    tree = render({ settingsOpen: false })
    textarea(tree)!.props.onChange!({ target: { value: '第二问' } })
    tree = render({ settingsOpen: false })
    findButton(tree, '发送')!.props.onClick!()
    await flush()

    expect(chatWithAi).toHaveBeenCalledTimes(2)
    expect(chatWithAi.mock.calls[1][0].messages).toEqual([
      { role: 'user', content: '第一问' },
      { role: 'assistant', content: answer().reply },
      { role: 'user', content: '第二问' },
    ])
  })

  it('renders the reply, collapsible tool trace with ok/failed badges and both proposal cards', async () => {
    vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    await flush()
    tree = render()

    const markup = full(tree)
    expect(markup).toContain('已生成草案，请核对差异。')
    // 工具轨迹：折叠标题含次数与失败计数，明细行含工具名与摘要。
    // 计数由数字与中文单位分段渲染（`工具调用 ` + `2` + ` 次`）。
    expect(markup).toContain('工具调用 ')
    expect(markup).toContain(' 次')
    expect(markup).toContain(' 失败')
    expect(markup).toContain('get_screen')
    expect(markup).toContain('Loaded screen main.')
    expect(markup).toContain('HMI009 unknown endpoint.')
    // 两张提案卡都渲染出来。
    expect(markup).toContain('画面提案')
    expect(markup).toContain('点表提案')
    expect(findButton(tree, '应用到画布')).toBeDefined()
    expect(findButton(tree, '应用到点表')).toBeDefined()
  })

  it('forwards apply clicks to the shell callbacks', async () => {
    vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const onApplyScreen = vi.fn()
    const onApplyTags = vi.fn()
    let tree = render({ onApplyScreen, onApplyTags })
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render({ onApplyScreen, onApplyTags })
    findButton(tree, '发送')!.props.onClick!()
    await flush()
    tree = render({ onApplyScreen, onApplyTags })

    findButton(tree, '应用到画布')!.props.onClick!()
    findButton(tree, '应用到点表')!.props.onClick!()
    expect(onApplyScreen).toHaveBeenCalledExactlyOnceWith(screenProposal, baseline, `${latestTurns[0].id}:screen`)
    expect(onApplyTags).toHaveBeenCalledExactlyOnceWith(tagsProposal, `${latestTurns[0].id}:tags`)
  })

  it('marks proposals as applied and blocks a second apply', async () => {
    vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    await flush()

    render()
    tree = render({
      tagsEtag: '"tags2"',
      applyStates: {
        [`${latestTurns[0].id}:screen`]: { signature: baseline.signature },
        [`${latestTurns[0].id}:tags`]: 'applied',
      },
    })
    const markup = full(tree)
    expect(markup).toContain('已应用到草稿（可 Ctrl+Z 撤销，满意后点击保存）')
    expect(markup).toContain('已应用到点表（已落盘并热重载）')
    expect(findButton(tree, '已应用')).toBeDefined()
  })

  it('retains the send baseline while the screen and tags reload', async () => {
    let respond!: (value: AiChatResponse) => void
    vi.spyOn(apiClient, 'chatWithAi').mockImplementation(() => new Promise((resolve) => { respond = resolve }))
    findButton(render(), '给 3AH 母线新增电流数值框')!.props.onClick!()
    const currentBaseline = { signature: screenBaselineSignature({ ...screen, title: '人工修改' }), etag: baseline.etag }
    render({ currentBaseline })
    respond(answer())
    await flush()

    const tree = render({ currentBaseline, tagsEtag: '"tags2"' })
    expect(latestTurns[0].screenBaseline).toEqual(baseline)
    expect(findButton(tree, '应用到画布')!.props.disabled).toBe(true)
    expect(findButton(tree, '应用到点表')!.props.disabled).toBe(true)
    expect(full(tree)).toContain('基于最新草稿重新生成提案')
    expect(full(tree)).toContain('基于最新点表重新生成提案')
    expect(findButton(render(), '应用到画布')!.props.disabled).toBe(false)
  })

  it('sends to a newly configured keyless model', async () => {
    const keyless = config({ baseUrl: 'http://127.0.0.1:11434/v1', hasApiKey: false, apiKeyMasked: null })
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    render({ config: null })
    const tree = render({ config: keyless })
    const prompt = findButton(tree, '给 3AH 母线新增电流数值框')!
    expect(prompt.props.disabled).toBe(false)
    prompt.props.onClick!()
    await flush()
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it('shows the sending state with a cancel button that aborts the in-flight request', async () => {
    let rejectWith: (cause: unknown) => void = () => {}
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockImplementation((_request, signal) =>
      new Promise<AiChatResponse>((_resolve, reject) => {
        rejectWith = reject
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }))

    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    tree = render()

    expect(text(tree)).toContain('正在生成草案…')
    const cancel = findButton(tree, '取消')
    expect(cancel).toBeDefined()
    expect(chatWithAi.mock.calls[0][1]!.aborted).toBe(false)

    cancel!.props.onClick!()
    await flush()

    expect(chatWithAi.mock.calls[0][1]!.aborted).toBe(true)
    rejectWith(new Error('aborted'))
    await flush()
    tree = render()
    expect(text(tree)).toContain('已取消本次请求。')
    expect(findButton(tree, '发送')).toBeDefined()
  })

  it('aborts the in-flight request when permissions tighten (disabled)', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockImplementation((_request, signal) =>
      new Promise<AiChatResponse>((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
          const error = new Error('aborted')
          error.name = 'AbortError'
          reject(error)
        })
      }))

    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    tree = render()
    const signal = chatWithAi.mock.calls[0][1]!

    // 权限收紧：壳层传 `disabled`，侧栏必须立刻中止在途请求。
    // 先提交一次 `disabled` 让 effect 执行，再渲染读取清理后的状态。
    render({ disabled: true })
    await flush()
    tree = render({ disabled: true })

    expect(signal.aborted).toBe(true)
    expect(text(tree)).not.toContain('正在生成草案…')
    expect(findButton(tree, '取消')).toBeUndefined()
  })

  it('clears the conversation and does not leak old turns into the next request', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '第一问' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    await flush()
    tree = render()
    expect(text(tree)).toContain('第一问')

    findButtonByLabel(tree, '清空对话')!.props.onClick!()
    tree = render()
    expect(text(tree)).not.toContain('第一问')
    expect(text(tree)).toContain('用自然语言描述要画的电气图')

    textarea(tree)!.props.onChange!({ target: { value: '第二问' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    await flush()
    expect(chatWithAi.mock.calls[1][0].messages).toEqual([{ role: 'user', content: '第二问' }])
  })

  it('surfaces 403 as a permission message and keeps the conversation usable', async () => {
    vi.spyOn(apiClient, 'chatWithAi').mockRejectedValue(new HmiApiError(403, { code: 'AI_DISABLED' }))
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    await flush()
    tree = render()

    expect(text(tree)).toContain('AI 助手仅在 dev 模式下对工程师/管理员开放（403）')
    expect(findButton(tree, '发送')).toBeDefined()
  })

  it('renders assistant text strictly as text, never as HTML', async () => {
    const payload = '<img src=x onerror="globalThis.__pwned=1"><script>alert(1)</script>'
    vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer({
      reply: payload,
      toolCalls: [{ name: 'get_screen', ok: true, summary: payload }],
      screenProposal: { ...screenProposal, summary: payload },
      tagsProposal: null,
    }))
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    findButton(tree, '发送')!.props.onClick!()
    await flush()
    tree = render()

    // 元素树里必须是**字符串文本节点**，而不是被解析出的元素。
    const bubbles: unknown[] = []
    const walk = (node: ReactNode) => {
      if (Array.isArray(node)) { node.forEach(walk); return }
      if (!node || typeof node !== 'object' || !('props' in (node as object))) return
      const props = (node as { props: Record<string, unknown> }).props
      if (props.className === 'hmi-ai__bubble hmi-ai__bubble--assistant') bubbles.push(props.children)
      walk(props.children as ReactNode)
    }
    walk(tree)
    expect(bubbles).toEqual([payload])

    // 转成 HTML 时按文本转义，不产生可执行元素。
    const html = renderToStaticMarkup(tree as ReactElement)
    expect(html).toContain('&lt;img src=x onerror=')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<script>alert')
  })
})
