import { useState } from 'react'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiChatResponse, AiConfigView, ScreenJson, ScreenProposal, TagsProposal } from '../contracts'
import { apiClient, HmiApiError } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { AiSidebar } from './AiSidebar'
import type { AiChatTurn } from './AiSidebar'
import { AiModelPicker } from './AiModelPicker'
import type { AiModelPickerProps } from './AiModelPicker'
import { ProposalDiffCard, TagsProposalDiffCard } from './ProposalDiffCard'
import { screenBaselineSignature } from './proposalBaseline'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '主接线', revision: 1,
  canvas: { width: 900, height: 600, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [{
    id: 'n-1', widgetId: 'power-source', x: 0, y: 0, width: 64, height: 48,
    props: { label: '3AH 电源' }, tagBindings: {},
  }],
  edges: [],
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
  placeholder?: string
  onChange?: (event: { target: { value: string } }) => void
  onKeyDown?: (event: {
    key: string
    shiftKey?: boolean
    ctrlKey?: boolean
    metaKey?: boolean
    altKey?: boolean
    repeat?: boolean
    keyCode?: number
    isComposing?: boolean
    nativeEvent?: { isComposing?: boolean; keyCode?: number }
    preventDefault: () => void
  }) => void
  onCompositionStart?: () => void
  onCompositionEnd?: () => void
  onPaste?: (event: {
    clipboardData: { files: File[] }
    preventDefault: () => void
  }) => void
}

const text = (tree: ReactNode) => JSON.stringify(tree)

/**
 * 把元素树中无 hooks 的纯组件（`ProposalDiffCard` 等）就地展开。
 *
 * 无 DOM 环境无法依赖真实渲染器；`AiModelPicker` 自带状态钩子，必须由
 * 独立的 hook 渲染器执行，不能在这里当普通函数调用。
 */
function expand(node: ReactNode): ReactNode {
  if (Array.isArray(node)) return node.map(expand)
  if (!node || typeof node !== 'object' || !('props' in (node as object)) || !('type' in (node as object))) {
    return node
  }
  const element = node as ReactElement<Record<string, unknown>>
  const type = element.type
  if (typeof type === 'function') {
    const name = (type as { name?: string }).name
    const children = element.props.children as ReactNode
    if (type !== ProposalDiffCard && type !== TagsProposalDiffCard && name !== 'ToolCalls') {
      return children === undefined
        ? element
        : { ...element, props: { ...element.props, children: expand(children) } }
    }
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

/** 发送入口按可访问名称定位：图标按钮不再依赖可见文字。 */
const sendButton = (tree: ReactNode) => findButtonByLabel(tree, '发送')
const stopButton = (tree: ReactNode) => findButtonByLabel(tree, '停止生成')
const fileInput = (tree: ReactNode) => findElement<{
  type?: string
  accept?: string
  multiple?: boolean
  onChange?: (event: { target: { files: File[]; value: string } }) => void
}>(tree, (element) => element.type === 'input' && element.props.type === 'file')

const textarea = (tree: ReactNode) => findElement<TextareaProps>(tree, (element) => element.type === 'textarea')

async function flush(times = 8): Promise<void> {
  for (let index = 0; index < times; index += 1) await Promise.resolve()
}

describe('AiSidebar', () => {
  it('renders the model status capsule and header actions', () => {
    const markup = text(render())
    expect(markup).toContain('AI 助手')
    expect(findButtonByLabel(render(), '模型状态：已就绪')).toBeDefined()
    const picker = findElement<AiModelPickerProps>(render(), (element) => element.type === AiModelPicker)
    expect(picker!.props.config?.model).toBe('gpt-4o-mini')
    expect(findButtonByLabel(render(), '模型设置')).toBeDefined()
    expect(findButtonByLabel(render(), '清空对话')).toBeDefined()
    // 右侧面板和运行抽屉均可直接关闭。
    expect(findButtonByLabel(render(), '关闭 AI 助手')).toBeDefined()
    expect(findButtonByLabel(render({ variant: 'panel' }), '关闭 AI 助手')).toBeDefined()
  })

  it('offers the picker only in the editor composer and lists removable references without sending', () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi')
    const onTogglePick = vi.fn(), onRemoveSelectedNode = vi.fn(), onClearSelectedNodes = vi.fn()
    expect(findButtonByLabel(render({ variant: 'drawer', onTogglePick }), '选择元素')).toBeUndefined()
    const tree = render({
      variant: 'panel', picking: true, onTogglePick, onRemoveSelectedNode, onClearSelectedNodes,
      selectedNodes: [{ id: '1KM', name: '接触器' }, { id: '1QS', name: '隔离开关' }],
    })
    const actions = findElement(tree, (element) => element.props.className === 'hmi-ai__actions')
    expect(findButtonByLabel(actions, '添加附件')).toBeDefined()
    expect(findElement(actions, (element) => element.type === AiModelPicker)).toBeDefined()
    const toggle = findButtonByLabel(actions, '选择元素')!
    expect(toggle.props).toMatchObject({ 'aria-pressed': true })
    toggle.props.onClick!()
    expect(onTogglePick).toHaveBeenCalledOnce()
    expect(text(tree)).toContain('接触器')
    expect(text(tree)).toContain('隔离开关')
    findButtonByLabel(tree, '移除元素 1QS')!.props.onClick!()
    findButton(tree, '清空')!.props.onClick!()
    expect(onRemoveSelectedNode).toHaveBeenCalledExactlyOnceWith('1QS')
    expect(onClearSelectedNodes).toHaveBeenCalledOnce()
    expect(chat).not.toHaveBeenCalled()
  })

  it('shows the live selected-node context in edit mode and an explicit empty state', () => {
    const selected = render({
      variant: 'panel',
      selectedNodes: [{ id: 'n-1', name: 'G5.1QF', widgetName: '断路器 (QF)' }],
    })
    expect(text(selected)).toContain('指定给 AI 的元素')
    expect(text(selected)).toContain('G5.1QF')
    expect(text(selected)).toContain('n-1')
    expect(text(selected)).toContain('断路器 (QF)')
    expect(text(selected)).toContain('未绑定变量')

    // 选中变化时，上下文条跟随渲染最新节点的名称与 ID。
    const next = render({
      variant: 'panel',
      selectedNodes: [{ id: 'n-2', name: 'T02 试验变', widgetName: '双绕组变压器' }],
    })
    expect(text(next)).toContain('T02 试验变')
    expect(text(next)).not.toContain('G5.1QF')

    const empty = render({ variant: 'panel', selectedNodes: [] })
    expect(text(empty)).toContain('点击下方“选择元素”')
    expect(text(empty)).not.toContain('查看元素详情')
  })

  it('shows compact pick details and removes the target without sending', () => {
    const remove = vi.fn()
    const notify = vi.fn()
    const tree = render({
      variant: 'panel', onRemoveSelectedNode: remove, onNotify: notify,
      selectedNodes: [{
        id: 'n-1', name: 'G5.1QF 母线分段断路器', widgetName: '断路器 (QF)',
        screenId: 'main', widgetId: 'breaker-qf', label: 'G5.1QF 母线分段断路器', locked: true,
        slots: [
          { slot: 'status', label: '分合状态', tagId: 'G5.1QF.status' },
          { slot: 'interlock', label: '联锁条件', tagId: null },
        ],
      }],
    })
    const markup = full(tree)
    expect(markup).toContain('G5.1QF 母线分段断路器')
    expect(markup).toContain('断路器 (QF)')
    expect(markup).toContain('查看元素详情')
    expect(markup).toContain('关联变量')
    expect(markup).toContain('1 项变量绑定')
    expect(markup).not.toContain('槽位')
    expect(markup).not.toContain('拾取')
    expect(markup).toContain('main')
    expect(markup).toContain('breaker-qf')
    expect(markup).toContain('G5.1QF.status')
    expect(markup).toContain('未绑定变量')
    expect(markup).toContain('锁定')
    findButtonByLabel(tree, '移除元素 n-1')!.props.onClick!()
    expect(remove).toHaveBeenCalledExactlyOnceWith('n-1')
    // 点开/移除目标都不触发聊天或写入。
    expect(notify).not.toHaveBeenCalled()
  })

  it('refuses to send a selected id that is no longer in the current draft', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const notify = vi.fn()
    const options = {
      variant: 'panel' as const, onNotify: notify,
      selectedNodes: [{ id: 'n-1', name: '电源' }, { id: 'n-gone', name: '旧设备' }],
    }
    textarea(render(options))!.props.onChange!({ target: { value: '把旧设备名称移到上面' } })
    const tree = render(options)
    sendButton(tree)!.props.onClick!()
    await flush()
    expect(chat).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('当前草稿'), 'warn')
  })

  it('sends the live draft node only when the selected id still exists', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const live = { ...screen, nodes: [{
      id: 'n-1', widgetId: 'breaker-qf', x: 0, y: 0, width: 40, height: 40,
      props: { label: 'G5.1QF' }, tagBindings: {},
    }] }
    const tree = render({
      variant: 'panel', selectedNodes: [{ id: 'n-1', name: 'G5.1QF' }],
      readRequestScreen: () => ({ screen: live, etag: baseline.etag }),
    })
    textarea(tree)!.props.onChange!({ target: { value: '给这个设备加说明书' } })
    const ready = render({
      variant: 'panel', selectedNodes: [{ id: 'n-1', name: 'G5.1QF' }],
      readRequestScreen: () => ({ screen: live, etag: baseline.etag }),
    })
    sendButton(ready)!.props.onClick!()
    await flush()
    expect(chat).toHaveBeenCalledTimes(1)
    expect(chat.mock.calls[0][0]).toMatchObject({
      selectedNodeId: 'n-1', selectedNodeIds: ['n-1'], currentDraftScreen: expect.objectContaining({ nodes: live.nodes }),
    })
    expect(chat.mock.calls[0][0]).not.toHaveProperty('tagBindings')
    expect(chat.mock.calls[0][0]).not.toHaveProperty('selectedNode')
  })


  it('never shows a stale edit selection in the run-mode drawer', () => {
    const markup = text(render({
      variant: 'drawer',
      selectedNodes: [{ id: 'n-1', name: 'G5.1QF', widgetName: '断路器 (QF)' }],
    }))
    expect(markup).not.toContain('指定给 AI 的元素')
    expect(markup).not.toContain('G5.1QF')
    expect(markup).not.toContain('n-1')
  })

  it('prompts to configure the model when nothing is configured', () => {
    const tree = render({ config: { ...config(), configured: false, hasApiKey: false, apiKeyMasked: null } })
    const markup = text(tree)
    expect(markup).toContain('未配置模型')
    expect(markup).toContain('配置模型接口后即可发起对话')
    expect(findButton(tree, '立即配置')).toBeDefined()
    // 未配置时真实发送入口被禁用，且快捷问题不再存在。
    expect(sendButton(tree)!.props.disabled).toBe(true)
    expect(findButton(tree, '给 3AH 母线新增电流数值框')).toBeUndefined()
  })

  it('removes the blank-chat heading, its description and the four quick prompts in both variants', () => {
    const removedCopy = [
      '用自然语言描述要画的电气图',
      'AI 只生成草案与 Diff 提案',
      '给 3AH 母线新增电流数值框',
      '检查当前画面诊断错误',
      '把选中的断路器接到 2AH 母线',
      '为当前画面补充一段操作说明文本',
    ]
    for (const variant of ['drawer', 'panel'] as const) {
      const tree = render({ variant })
      const markup = full(tree)
      for (const copy of removedCopy) expect(markup).not.toContain(copy)
      // 空消息区留白：没有空态文案容器，也没有快捷问题容器。
      expect(markup).not.toContain('hmi-ai__empty')
      expect(markup).not.toContain('hmi-ai__chips')
      // 输入区与发送入口仍在底部，且不再出现任何键盘说明。
      expect(textarea(tree)).toBeDefined()
      expect(textarea(tree)!.props.placeholder).toBe('描述你想做的修改…')
      expect(markup).not.toContain('Ctrl+Enter')
      expect(markup).not.toContain('Shift+Enter')
      expect(markup).not.toContain('Enter 发送')
      expect(sendButton(tree)).toBeDefined()
      expect(text(tree)).toContain('hmi-ai__composer')
    }
  })

  it('sends with Enter, attaching the draft and selected node in edit mode', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render({
      variant: 'panel', selectedNodes: [{ id: 'n-1', name: '电源' }],
    })
    const input = textarea(tree)!
    input.props.onChange!({ target: { value: '给 3AH 母线新增电流数值框' } })
    tree = render({ variant: 'panel', selectedNodes: [{ id: 'n-1', name: '电源' }] })
    const preventDefault = vi.fn()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault })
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

  it('only sends on an unmodified Enter; Shift, Ctrl/Meta/Alt, repeat and IME never send', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '检查当前画面诊断错误' } })
    tree = render()
    const shiftPrevent = vi.fn()
    const ctrlPrevent = vi.fn()
    const metaPrevent = vi.fn()
    const altPrevent = vi.fn()
    const repeatPrevent = vi.fn()
    const imePrevent = vi.fn()

    textarea(tree)!.props.onKeyDown!({ key: 'Enter', shiftKey: true, preventDefault: shiftPrevent })
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', ctrlKey: true, preventDefault: ctrlPrevent })
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', metaKey: true, preventDefault: metaPrevent })
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', altKey: true, preventDefault: altPrevent })
    // 长按 repeat 只吞掉这次按键，不再发第二条。
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', repeat: true, preventDefault: repeatPrevent })
    textarea(tree)!.props.onCompositionStart!()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault: imePrevent })
    textarea(tree)!.props.onCompositionEnd!()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault: imePrevent })
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', keyCode: 229, preventDefault: imePrevent })
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault: imePrevent })
    // 等过合成结束的短保护窗口，仍要按 229 / isComposing 拦住输入法确认键。
    await new Promise((resolve) => setTimeout(resolve, 60))
    tree = render()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', keyCode: 229, preventDefault: imePrevent })
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', nativeEvent: { isComposing: true }, preventDefault: imePrevent })
    await flush()

    expect(chatWithAi).not.toHaveBeenCalled()
    expect(shiftPrevent).not.toHaveBeenCalled()
    expect(ctrlPrevent).not.toHaveBeenCalled()
    expect(metaPrevent).not.toHaveBeenCalled()
    expect(altPrevent).not.toHaveBeenCalled()
    expect(repeatPrevent).toHaveBeenCalledTimes(1)
    expect(imePrevent).not.toHaveBeenCalled()
  })

  it('does not send empty content and lets Enter send only one message', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render()
    expect(sendButton(tree)!.props.disabled).toBe(true)
    sendButton(tree)!.props.onClick!()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault: vi.fn() })
    await flush()
    expect(chatWithAi).not.toHaveBeenCalled()

    textarea(tree)!.props.onChange!({ target: { value: '  把名称移到上面  ' } })
    tree = render()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault: vi.fn() })
    // 同一 tick 再触发一次（长按/重复点击）仍只发一条。
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault: vi.fn() })
    await flush()
    expect(chatWithAi).toHaveBeenCalledTimes(1)
    expect(chatWithAi.mock.calls[0][0].messages).toEqual([{ role: 'user', content: '把名称移到上面' }])
    expect(chatWithAi.mock.calls[0][0]).not.toHaveProperty('model')
    expect(chatWithAi.mock.calls[0][0]).not.toHaveProperty('attachments')
  })

  it('reads files asynchronously and only uploads them on an explicit send', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const update = vi.fn()
    const tree = render({ attachments: [], onAttachmentsChange: update })
    const input = fileInput(tree)!
    expect(input.props.accept).toContain('.png')
    expect(input.props.accept).toContain('.log')
    expect(input.props.multiple).toBe(true)
    input.props.onChange!({
      target: { files: [new File(['hello'], 'notes.txt', { type: 'text/plain' })], value: '' },
    })
    await flush(20)

    expect(chatWithAi).not.toHaveBeenCalled()
    const pending = update.mock.calls.at(-1)![0]
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ name: 'notes.txt', mediaType: 'text/plain', previewUrl: null })
    expect(pending[0].dataBase64).toBe(btoa('hello'))

    const ready = render({ attachments: pending, onAttachmentsChange: update })
    expect(full(ready)).toContain('notes.txt')
    expect(sendButton(ready)!.props.disabled).toBe(false)
    sendButton(ready)!.props.onClick!()
    await flush()

    const request = chatWithAi.mock.calls[0][0]
    expect(request.messages).toEqual([{ role: 'user', content: '' }])
    expect(request.attachments).toEqual([{ name: 'notes.txt', mediaType: 'text/plain', dataBase64: btoa('hello') }])
    expect(request).not.toHaveProperty('model')
    expect(update.mock.calls.at(-1)![0]).toEqual([])
  })

  it('shows removable attachment chips and drops a read that finishes after clear', async () => {
    const update = vi.fn()
    let tree = render({ attachments: [], onAttachmentsChange: update })
    fileInput(tree)!.props.onChange!({
      target: { files: [new File(['hello'], 'late.txt', { type: 'text/plain' })], value: '' },
    })
    findButtonByLabel(tree, '清空对话')!.props.onClick!()
    await flush(20)
    expect(update.mock.calls.every(([next]) => next.length === 0)).toBe(true)

    const pending = [{
      id: 'att-1', name: '很长的设备清单与试验记录文件名称.csv', mediaType: 'text/csv',
      size: 2048, dataBase64: btoa('a,b'), previewUrl: null,
    }]
    tree = render({ attachments: pending, onAttachmentsChange: update })
    expect(full(tree)).toContain('很长的设备清单与试验记录文件名称.csv')
    findButtonByLabel(tree, '移除附件 很长的设备清单与试验记录文件名称.csv')!.props.onClick!()
    expect(update).toHaveBeenLastCalledWith([])
  })

  it('accepts a pasted screenshot with a readable Chinese name and image preview', async () => {
    const update = vi.fn()
    const tree = render({ attachments: [], onAttachmentsChange: update })
    const preventDefault = vi.fn()
    textarea(tree)!.props.onPaste!({
      clipboardData: { files: [new File(['png-bytes'], 'image.png', { type: 'image/png' })] },
      preventDefault,
    })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    await flush(20)
    const pending = update.mock.calls.at(-1)![0]
    expect(pending).toHaveLength(1)
    expect(pending[0].name).toMatch(/^截图-/)
    expect(pending[0].mediaType).toBe('image/png')
    expect(pending[0].previewUrl).toMatch(/^data:image\/png;base64,/)
  })

  it('accepts a dropped file and clears the drop highlight', async () => {
    const update = vi.fn()
    let tree = render({ attachments: [], onAttachmentsChange: update })
    const card = () => findElement<{
      'data-dragging'?: string
      onDragOver?: (event: { dataTransfer: { types: string[] }; preventDefault: () => void }) => void
      onDrop?: (event: { dataTransfer: { files: File[] }; preventDefault: () => void }) => void
    }>(tree, (element) => element.props.className === 'hmi-ai__composer-card')

    card()!.props.onDragOver!({ dataTransfer: { types: ['Files'] }, preventDefault: vi.fn() })
    tree = render({ attachments: [], onAttachmentsChange: update })
    expect(card()!.props['data-dragging']).toBe('true')

    const prevent = vi.fn()
    card()!.props.onDrop!({
      dataTransfer: { files: [new File(['{"a":1}'], 'drop.json', { type: 'application/json' })] },
      preventDefault: prevent,
    })
    expect(prevent).toHaveBeenCalledTimes(1)
    await flush(20)
    const pending = update.mock.calls.at(-1)![0]
    expect(pending[0]).toMatchObject({ name: 'drop.json', mediaType: 'application/json' })
    tree = render({ attachments: pending, onAttachmentsChange: update })
    expect(card()!.props['data-dragging']).toBeUndefined()
  })

  it('sends the temporary model on the request without saving shared settings', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const save = vi.spyOn(apiClient, 'saveAiConfig')
    let tree = render({ selectedModel: 'gpt-4.1-mini' })
    textarea(tree)!.props.onChange!({ target: { value: '检查画面' } })
    tree = render({ selectedModel: 'gpt-4.1-mini' })
    sendButton(tree)!.props.onClick!()
    await flush()
    expect(chat).toHaveBeenCalledTimes(1)
    expect(chat.mock.calls[0][0].model).toBe('gpt-4.1-mini')
    expect(save).not.toHaveBeenCalled()
  })
  it('blocks a send while attachments are still being read', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const notify = vi.fn()
    const update = vi.fn()
    const tree = render({ attachments: [], onAttachmentsChange: update, onNotify: notify })
    textarea(tree)!.props.onChange!({ target: { value: '读取附件时不要发送' } })
    const ready = render({ attachments: [], onAttachmentsChange: update, onNotify: notify })
    fileInput(ready)!.props.onChange!({
      target: { files: [new File(['late'], 'late.txt', { type: 'text/plain' })], value: '' },
    })
    sendButton(ready)!.props.onClick!()
    expect(chatWithAi).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('附件正在读取'), 'warn')
    await flush(20)
    expect(update.mock.calls.at(-1)![0]).toHaveLength(1)
  })

  it('clears the temporary model and pending attachments with the conversation', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const modelChange = vi.fn()
    const attachmentChange = vi.fn()
    let tree = render({
      selectedModel: 'gpt-4.1-mini', onSelectedModelChange: modelChange,
      attachments: [], onAttachmentsChange: attachmentChange,
    })
    textarea(tree)!.props.onChange!({ target: { value: '第一问' } })
    tree = render({
      selectedModel: 'gpt-4.1-mini', onSelectedModelChange: modelChange,
      attachments: [], onAttachmentsChange: attachmentChange,
    })
    sendButton(tree)!.props.onClick!()
    await flush()
    expect(chat).toHaveBeenCalledTimes(1)

    findButtonByLabel(tree, '清空对话')!.props.onClick!()
    expect(modelChange).toHaveBeenLastCalledWith(null)
    expect(attachmentChange).toHaveBeenLastCalledWith([])
    tree = render({
      selectedModel: 'gpt-4.1-mini', onSelectedModelChange: modelChange,
      attachments: [], onAttachmentsChange: attachmentChange,
    })
    expect(text(tree)).not.toContain('第一问')
  })

  it('never sends the local draft from run mode', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render({ variant: 'drawer', selectedNodes: [{ id: 'n-1', name: '电源' }] })
    textarea(tree)!.props.onChange!({ target: { value: '检查当前画面诊断错误' } })
    tree = render({ variant: 'drawer', selectedNodes: [{ id: 'n-1', name: '电源' }] })
    sendButton(tree)!.props.onClick!()
    await flush()

    const [request] = chatWithAi.mock.calls[0]
    expect(request).toMatchObject({ screenId: 'main' })
    expect(request).not.toHaveProperty('currentDraftScreen')
    expect(request).not.toHaveProperty('selectedNodeId')
    expect(request).not.toHaveProperty('selectedNodeIds')
    expect(request).not.toHaveProperty('attachments')
  })

  it('blocks Enter and the send button while model settings are open', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render({ settingsOpen: true })
    textarea(tree)!.props.onChange!({ target: { value: '设置打开时不应发送' } })
    tree = render({ settingsOpen: true })

    const preventDefault = vi.fn()
    textarea(tree)!.props.onKeyDown!({ key: 'Enter', preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    // 直接调用已禁用按钮的 onClick，验证事件入口本身也有保护，而不只依赖 disabled。
    sendButton(tree)!.props.onClick!()
    await flush()

    expect(chatWithAi).not.toHaveBeenCalled()
    expect(sendButton(tree)!.props.disabled).toBe(true)
    expect(findButton(tree, '给 3AH 母线新增电流数值框')).toBeUndefined()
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
    sendButton(tree)!.props.onClick!()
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
    sendButton(tree)!.props.onClick!()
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
    sendButton(tree)!.props.onClick!()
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
    sendButton(tree)!.props.onClick!()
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
    sendButton(tree)!.props.onClick!()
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
    textarea(render())!.props.onChange!({ target: { value: '给 3AH 母线新增电流数值框' } })
    sendButton(render())!.props.onClick!()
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
    textarea(render({ config: keyless }))!.props.onChange!({ target: { value: '检查当前画面诊断错误' } })
    const tree = render({ config: keyless })
    const send = sendButton(tree)!
    expect(send.props.disabled).toBe(false)
    send.props.onClick!()
    await flush()
    expect(chat).toHaveBeenCalledTimes(1)
    expect(chat.mock.calls[0][0]).toMatchObject({
      screenId: 'main', messages: [{ role: 'user', content: '检查当前画面诊断错误' }],
    })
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
    sendButton(tree)!.props.onClick!()
    tree = render()

    expect(text(tree)).toContain('正在生成草案…')
    const cancel = stopButton(tree)
    expect(cancel).toBeDefined()
    expect(chatWithAi.mock.calls[0][1]!.aborted).toBe(false)

    cancel!.props.onClick!()
    await flush()

    expect(chatWithAi.mock.calls[0][1]!.aborted).toBe(true)
    rejectWith(new Error('aborted'))
    await flush()
    tree = render()
    expect(text(tree)).toContain('已取消本次请求。')
    expect(sendButton(tree)).toBeDefined()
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
    sendButton(tree)!.props.onClick!()
    tree = render()
    const signal = chatWithAi.mock.calls[0][1]!

    // 权限收紧：壳层传 `disabled`，侧栏必须立刻中止在途请求。
    // 先提交一次 `disabled` 让 effect 执行，再渲染读取清理后的状态。
    render({ disabled: true })
    await flush()
    tree = render({ disabled: true })

    expect(signal.aborted).toBe(true)
    expect(text(tree)).not.toContain('正在生成草案…')
    expect(stopButton(tree)).toBeUndefined()
  })

  it('clears the conversation and does not leak old turns into the next request', async () => {
    const chatWithAi = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '第一问' } })
    tree = render()
    sendButton(tree)!.props.onClick!()
    await flush()
    tree = render()
    expect(text(tree)).toContain('第一问')

    textarea(tree)!.props.onChange!({ target: { value: '清空前未发送的提问' } })
    tree = render()
    expect(textarea(tree)!.props.value).toBe('清空前未发送的提问')
    findButtonByLabel(tree, '清空对话')!.props.onClick!()
    tree = render()
    expect(text(tree)).not.toContain('第一问')
    // 清空后回到留白的空消息区：引导标题、说明与快捷问题都不再出现。
    expect(text(tree)).not.toContain('用自然语言描述要画的电气图')
    expect(text(tree)).not.toContain('AI 只生成草案与 Diff 提案')
    expect(text(tree)).not.toContain('给 3AH 母线新增电流数值框')
    expect(textarea(tree)!.props.value).toBe('')

    textarea(tree)!.props.onChange!({ target: { value: '第二问' } })
    tree = render()
    sendButton(tree)!.props.onClick!()
    await flush()
    expect(chatWithAi.mock.calls[1][0].messages).toEqual([{ role: 'user', content: '第二问' }])
  })

  it('clears the open drawer input on a screen change and keeps Enter from sending the old text', () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const drawer = (id: string) => render({
      variant: 'drawer', activeScreenId: id,
      readRequestScreen: () => ({ screen: { ...screen, id }, etag: baseline.etag }),
    })
    textarea(drawer('main'))!.props.onChange!({ target: { value: '只问主画面' } })
    expect(textarea(drawer('main'))!.props.value).toBe('只问主画面')
    drawer('aux')
    const next = drawer('aux')
    expect(textarea(next)!.props.value).toBe('')
    textarea(next)!.props.onKeyDown!({ key: 'Enter', preventDefault: vi.fn() })
    expect(chat).not.toHaveBeenCalled()
  })

  it('clears a pending edit even before the first chat message', () => {
    const onDraftChange = vi.fn()
    const tree = render({ variant: 'panel', draft: '尚未发送', onDraftChange })
    const clearButton = findButtonByLabel(tree, '清空对话')!
    expect(clearButton.props.disabled).toBe(false)
    clearButton.props.onClick!()
    expect(onDraftChange).toHaveBeenCalledExactlyOnceWith('')
  })

  it('restores an exact unsent panel draft supplied by the shell after a remount', () => {
    const write = vi.fn()
    const exact = 'EXACT_UNSENT_TEXT\n  保留行首空格与换行  '
    const tree = render({ variant: 'panel', draft: exact, onDraftChange: write })
    expect(textarea(tree)!.props.value).toBe(exact)

    textarea(tree)!.props.onChange!({ target: { value: '编辑中的新文字\n' } })
    expect(write).toHaveBeenCalledExactlyOnceWith('编辑中的新文字\n')

    // 受控：文字归壳层持有，卸载重挂后仍能读回同一份原文，不依赖组件内残留。
    renderer.unmount()
    const remounted = render({ variant: 'panel', draft: exact, onDraftChange: write })
    expect(textarea(remounted)!.props.value).toBe(exact)
  })

  it('never lets the run-mode drawer inherit or report an edit draft', () => {
    const write = vi.fn()
    const tree = render({ variant: 'drawer', draft: '编辑态未发送文字', onDraftChange: write })
    // 运行态抽屉只用自己的输入状态，不显示编辑态草稿，也不回写壳层。
    expect(textarea(tree)!.props.value).toBe('')
    textarea(tree)!.props.onChange!({ target: { value: '抽屉自己的文字' } })
    const next = render({ variant: 'drawer', draft: '编辑态未发送文字', onDraftChange: write })
    expect(textarea(next)!.props.value).toBe('抽屉自己的文字')
    expect(write).not.toHaveBeenCalled()
  })

  it('clears the shell draft as soon as a panel send is accepted', async () => {
    const chat = vi.spyOn(apiClient, 'chatWithAi').mockResolvedValue(answer())
    const write = vi.fn()
    const tree = render({
      variant: 'panel', selectedNodes: [{ id: 'n-1', name: '电源' }], draft: '已录入但未发送', onDraftChange: write,
    })
    sendButton(tree)!.props.onClick!()
    await flush()
    expect(chat).toHaveBeenCalledTimes(1)
    // 发送成功即清空同一份草稿，切页签回来不会“复活”已发送的文字。
    expect(write).toHaveBeenCalledExactlyOnceWith('')
  })

  it('surfaces 403 as a permission message and keeps the conversation usable', async () => {
    vi.spyOn(apiClient, 'chatWithAi').mockRejectedValue(new HmiApiError(403, { code: 'AI_DISABLED' }))
    let tree = render()
    textarea(tree)!.props.onChange!({ target: { value: '画图' } })
    tree = render()
    sendButton(tree)!.props.onClick!()
    await flush()
    tree = render()

    expect(text(tree)).toContain('AI 助手仅在 dev 模式下对工程师/管理员开放（403）')
    expect(sendButton(tree)).toBeDefined()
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
    sendButton(tree)!.props.onClick!()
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
