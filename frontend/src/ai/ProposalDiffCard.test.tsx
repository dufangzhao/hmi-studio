import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { DiagnosticItem, ScreenJson, ScreenProposal, TagsProposal } from '../contracts'
import { ProposalDiffCard, TagsProposalDiffCard } from './ProposalDiffCard'

const noop = () => {}

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'main', title: '主接线', revision: 2,
  canvas: { width: 900, height: 600, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [], edges: [],
}

function diagnostic(over: Partial<DiagnosticItem> = {}): DiagnosticItem {
  return { code: 'HMI009', severity: 'error', file: 'screens/main.json', path: '/edges/0', message: '未知端点。', ...over }
}

function screenProposal(over: Partial<ScreenProposal> = {}): ScreenProposal {
  return {
    summary: '给 3AH 母线新增电流数值框',
    screenId: 'main',
    baseEtag: 'rev2', fromDraft: false,
    valid: true,
    diagnostics: [],
    diff: {
      addedNodes: ['n-a'], modifiedNodes: ['n-b'], removedNodes: ['n-c'],
      addedEdges: ['e-a'], modifiedEdges: ['e-b'], removedEdges: ['e-c'],
    },
    screen,
    ...over,
  }
}

function tagsProposal(over: Partial<TagsProposal> = {}): TagsProposal {
  return {
    summary: '补充 2AH 电流点位',
    baseEtag: 'tags1',
    valid: true,
    diagnostics: [],
    diff: { addedTags: ['2AH.I'], modifiedTags: ['2AH.U'], removedTags: ['2AH.old'] },
    tagsCatalog: { schemaVersion: '1.0', devices: [], tags: [] },
    ...over,
  }
}

/** 匹配「指定文案的主按钮」并判定其 `disabled` 状态（无 DOM 环境，直接断言静态标记）。 */
function buttonState(markup: string, label: string): { disabled: boolean } {
  const pattern = new RegExp(`<button[^>]*>${label}</button>`)
  const match = markup.match(pattern)
  if (!match) throw new Error(`未找到按钮「${label}」：${markup.slice(0, 400)}`)
  const tag = match[0]
  expect(tag).not.toContain(' title=')
  return { disabled: /disabled=""/.test(tag) }
}

describe('ProposalDiffCard', () => {
  it('renders +added / ~modified / -removed badges and collapsible id lists', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard proposal={screenProposal()} activeScreenId="main" onApply={noop} />,
    )

    expect(markup).toContain('画面提案')
    expect(markup).toContain('给 3AH 母线新增电流数值框')
    // 节点与连线各自的 +/~/- 徽标。
    expect(markup).toContain('+1 新增')
    expect(markup).toContain('~1 修改')
    expect(markup).toContain('-1 删除')
    expect(markup).toContain('0 error')
    expect(markup).toContain('变更明细（6 项）')
    // 明细用原生 details 承载：逐行 ID 默认可见，便于核对提案范围。
    expect(markup).toContain('<details class="hmi-ai-ids" open="">')
    expect(markup).toContain('n-a')
    expect(markup).toContain('e-c')
    // 每行按真实 ID 与类型（节点/连线）成行渲染。
    expect(markup).toContain('hmi-ai-diff__line')
    expect(markup).toContain('新增节点（1）')
  })

  it('renders only trustworthy per-line details from the proposal payload', () => {
    const richScreen: ScreenJson = {
      ...screen,
      nodes: [{
        id: 'n-a', widgetId: 'breaker-qf', x: 0, y: 0, width: 56, height: 72,
        props: { label: '1QF' }, tagBindings: {},
      }],
      edges: [{
        id: 'e-a', source: { nodeId: 'n-a', portId: 'p1' },
        target: { nodeId: 'n-b', portId: 'p2' }, kind: 'cable',
      }],
    }
    const markup = renderToStaticMarkup(
      <ProposalDiffCard
        proposal={screenProposal({
          screen: richScreen,
          diff: {
            addedNodes: ['n-a'], modifiedNodes: [], removedNodes: ['n-gone'],
            addedEdges: ['e-a'], modifiedEdges: [], removedEdges: ['e-gone'],
          },
        })}
        activeScreenId="main" onApply={noop}
      />,
    )

    // 节点/连线的类型与位号来自提案返回的最终画面，逐行展示真实 ID + 可信细节。
    expect(markup).toContain('breaker-qf · 1QF')
    expect(markup).toContain('n-a.p1 → n-b.p2 · cable')
    // 被删除对象不在最终画面里，只展示真实 ID，不捏造字段细节。
    expect(markup).toContain('n-gone')
    expect(markup).not.toContain('n-gone ·')
  })

  it('renders tag type details only when the merged catalog contains the tag', () => {
    const markup = renderToStaticMarkup(
      <TagsProposalDiffCard
        proposal={tagsProposal({
          tagsCatalog: {
            schemaVersion: '1.0', devices: [],
            tags: [{
              id: '2AH.I', name: '2AH 电流', dataType: 'float64', access: 'ro',
              deviceId: 'dev-2ah', unit: 'A',
            }],
          },
        })}
        onApply={noop}
      />,
    )

    expect(markup).toContain('2AH 电流 · double · A')
    // 修改/删除点位未出现在合并后的点表时，不补造任何细节。
    expect(markup).toContain('2AH.U')
    expect(markup).toContain('2AH.old')
  })

  it('hard-disables apply when any diagnostic is an error and explains why', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard
        proposal={screenProposal({ diagnostics: [diagnostic()], valid: false })}
        activeScreenId="main" onApply={noop}
      />,
    )

    expect(markup).toContain('1 error')
    expect(markup).toContain('存在 1 项校验错误，必须清零后才能应用。')
    expect(markup).toContain('HMI009')
    expect(markup).toContain('未知端点。')
    expect(buttonState(markup, '应用到画布').disabled).toBe(true)
  })

  it('hard-disables apply for a cross-screen proposal and names both screens', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard proposal={screenProposal({ screenId: 'other-screen' })} activeScreenId="main" onApply={noop} />,
    )

    expect(markup).toContain('提案针对画面「other-screen」，当前画面为「main」，跨屏提案无法应用。')
    expect(buttonState(markup, '应用到画布').disabled).toBe(true)
  })

  it('hard-disables apply when the backend marks the proposal invalid', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard proposal={screenProposal({ valid: false })} activeScreenId="main" onApply={noop} />,
    )
    expect(markup).toContain('后端校验未通过，不能应用到画布。')
    expect(buttonState(markup, '应用到画布').disabled).toBe(true)
  })

  it('enables apply with zero errors on the active screen', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard proposal={screenProposal()} activeScreenId="main" onApply={noop} />,
    )
    expect(buttonState(markup, '应用到画布').disabled).toBe(false)
    expect(markup).not.toContain('必须清零')
  })

  it('calls back with the exact proposal when the enabled button fires', () => {
    // 卡片本身无 hooks，可直接调用取事件处理器（静态标记不含 onClick）。
    const onApply = vi.fn()
    const proposal = screenProposal()
    const tree = ProposalDiffCard({ proposal, activeScreenId: 'main', onApply })
    const button = findElement(tree, (node) => node.type === 'button')
    expect(button?.props.children).toBe('应用到画布')
    ;(button?.props.onClick as () => void)()
    expect(onApply).toHaveBeenCalledExactlyOnceWith(proposal)
  })

  it('treats warnings alone as non-blocking', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard
        proposal={screenProposal({ diagnostics: [diagnostic({ severity: 'warn', code: 'HMI014' })] })}
        activeScreenId="main" onApply={noop}
      />,
    )
    expect(markup).toContain('1 warn')
    expect(markup).not.toContain('必须清零')
    expect(buttonState(markup, '应用到画布').disabled).toBe(false)
  })

  it('shows the applied hint and locks the button once applied', () => {
    const markup = renderToStaticMarkup(
      <ProposalDiffCard proposal={screenProposal()} activeScreenId="main" applied onApply={noop} />,
    )
    expect(markup).toContain('已应用到草稿（可 Ctrl+Z 撤销，满意后点击保存）')
    expect(buttonState(markup, '已应用').disabled).toBe(true)
  })

  it('renders malicious HTML strictly as text, never as markup', () => {
    const payload = '<img src=x onerror="globalThis.__pwned=1"><script>alert(1)</script>'
    const markup = renderToStaticMarkup(
      <ProposalDiffCard
        proposal={screenProposal({
          summary: payload,
          diagnostics: [diagnostic({ message: payload, code: '<b>HMI009</b>' })],
        })}
        activeScreenId="main" onApply={noop}
      />,
    )

    // 原文以转义文本出现，不产生任何可执行元素。
    expect(markup).toContain('&lt;img src=x onerror=')
    expect(markup).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(markup).not.toContain('<img')
    expect(markup).not.toContain('<script')
    expect(markup).not.toContain('onerror="globalThis')
    expect(markup).not.toContain('<b>HMI009</b>')
  })
})

describe('TagsProposalDiffCard', () => {
  it('renders point diff counts and unlocks apply with zero errors', () => {
    const markup = renderToStaticMarkup(<TagsProposalDiffCard proposal={tagsProposal()} onApply={noop} />)

    expect(markup).toContain('点表提案')
    expect(markup).toContain('补充 2AH 电流点位')
    expect(markup).toContain('aria-label="变量差异统计"')
    expect(markup).toContain('新增变量')
    expect(markup).toContain('修改变量')
    expect(markup).toContain('删除变量')
    expect(markup).toContain('+1 新增')
    expect(markup).toContain('~1 修改')
    expect(markup).toContain('-1 删除')
    expect(markup).toContain('0 error')
    expect(buttonState(markup, '应用到点表').disabled).toBe(false)
  })

  it('locks apply for tag proposals with errors or invalid state', () => {
    const errored = renderToStaticMarkup(
      <TagsProposalDiffCard proposal={tagsProposal({ diagnostics: [diagnostic({ code: 'HMI003' })] })} onApply={noop} />,
    )
    expect(errored).toContain('存在 1 项校验错误，必须清零后才能写入点表。')
    expect(buttonState(errored, '应用到点表').disabled).toBe(true)

    const invalid = renderToStaticMarkup(
      <TagsProposalDiffCard proposal={tagsProposal({ valid: false })} onApply={noop} />,
    )
    expect(invalid).toContain('后端校验未通过，不能写入点表。')
    expect(buttonState(invalid, '应用到点表').disabled).toBe(true)
  })

  it('does not inject tag ids or summaries as HTML', () => {
    const markup = renderToStaticMarkup(
      <TagsProposalDiffCard
        proposal={tagsProposal({
          summary: '<iframe src="javascript:alert(1)"></iframe>',
          diff: { addedTags: ['<svg onload=alert(1)>'], modifiedTags: [], removedTags: [] },
        })}
        onApply={noop}
      />,
    )
    expect(markup).toContain('&lt;iframe src=')
    expect(markup).toContain('&lt;svg onload=alert(1)&gt;')
    expect(markup).not.toContain('<iframe')
    expect(markup).not.toContain('<svg onload')
  })
})

/** 深度优先查找第一个匹配的 React 元素（含函数组件展开后的子树）。 */
function findElement(
  node: unknown,
  matches: (element: { type: unknown; props: Record<string, unknown> }) => boolean,
): { type: unknown; props: Record<string, unknown> } | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, matches)
      if (found) return found
    }
    return undefined
  }
  if (node && typeof node === 'object' && 'props' in (node as object) && 'type' in (node as object)) {
    const element = node as { type: unknown; props: Record<string, unknown> }
    if (matches(element)) return element
    return findElement(element.props.children, matches)
  }
  return undefined
}
