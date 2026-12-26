import { readFileSync } from 'node:fs'
import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ControlCatalog, TagDefinition, TagRuntimeValue } from '../contracts'
import { apiClient } from '../services/apiClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { SimulatorDrawer, ValueEntry } from './SimulatorDrawer'
import { splitGroupPath } from './simulatorGroups'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

type DrawerProps = ComponentProps<typeof SimulatorDrawer>

interface FakeKeyboardEvent {
  type: string
  key: string
  keyCode: number
  isComposing: boolean
  defaultPrevented: boolean
  stopped: boolean
  immediateStopped: boolean
  preventDefault: () => void
  stopPropagation: () => void
  stopImmediatePropagation: () => void
}

function makeKeyEvent(key: string): FakeKeyboardEvent {
  const event: FakeKeyboardEvent = {
    type: 'keydown',
    key,
    keyCode: key === 'Escape' ? 27 : key === 'Enter' ? 13 : 0,
    isComposing: false,
    defaultPrevented: false,
    stopped: false,
    immediateStopped: false,
    preventDefault() { event.defaultPrevented = true },
    stopPropagation() { event.stopped = true },
    stopImmediatePropagation() { event.immediateStopped = true },
  }
  return event
}

function createFakeWindow() {
  const captureListeners: Array<(event: FakeKeyboardEvent) => void> = []
  const bubbleListeners: Array<(event: FakeKeyboardEvent) => void> = []
  return {
    addEventListener(type: string, fn: (event: FakeKeyboardEvent) => void, opts?: boolean | { capture?: boolean }) {
      if (type !== 'keydown') return
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
      ;(capture ? captureListeners : bubbleListeners).push(fn)
    },
    removeEventListener(type: string, fn: (event: FakeKeyboardEvent) => void, opts?: boolean | { capture?: boolean }) {
      if (type !== 'keydown') return
      const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
      const list = capture ? captureListeners : bubbleListeners
      const idx = list.indexOf(fn)
      if (idx >= 0) list.splice(idx, 1)
    },
    dispatchKey(key: string) {
      const event = makeKeyEvent(key)
      for (const fn of [...captureListeners]) {
        fn(event)
        if (event.immediateStopped || event.stopped) return event
      }
      for (const fn of [...bubbleListeners]) {
        fn(event)
        if (event.immediateStopped || event.stopped) return event
      }
      return event
    },
  }
}

function findAllElements<P = Record<string, unknown>>(
  tree: ReactNode,
  matches: (element: { type: unknown; props: Record<string, unknown> }) => boolean,
  out: Array<{ type: unknown; props: P }> = [],
): Array<{ type: unknown; props: P }> {
  if (Array.isArray(tree)) {
    for (const child of tree) findAllElements(child, matches, out)
  } else if (tree && typeof tree === 'object' && 'props' in tree) {
    const el = tree as unknown as { type: unknown; props: Record<string, unknown> }
    if (matches(el)) out.push(el as unknown as { type: unknown; props: P })
    findAllElements(el.props.children as ReactNode, matches, out)
  }
  return out
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && 'props' in node) {
    return textOf((node as { props: { children?: ReactNode } }).props.children)
  }
  return ''
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve()
}

function makeCatalog(over: Partial<ControlCatalog> = {}): ControlCatalog {
  return {
    tags: new Map(),
    screenBlocks: new Map(),
    duplicates: new Set(),
    live: false,
    verified: true,
    devices: [],
    ...over,
  }
}

function baseProps(over: Partial<DrawerProps> = {}): DrawerProps {
  return {
    tags: [],
    values: {},
    drift: false,
    driftPending: false,
    onDriftChange: vi.fn(),
    onClose: vi.fn(),
    onNotify: vi.fn(),
    ...over,
  }
}

describe('SimulatorDrawer', () => {
  let renderer: ReturnType<typeof createHookRenderer>

  beforeEach(() => {
    renderer = createHookRenderer()
  })

  afterEach(() => {
    renderer.unmount()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['simulator', 'modbus-tcp'] as const)('shows a paused %s source even with drift on', (protocol) => {
    const html = renderToStaticMarkup(
      <SimulatorDrawer
        tags={[{ id: 'MTR_Ia', name: 'A相电流', dataType: 'float64', deviceId: 'sim-2', access: 'ro' }]}
        controlCatalog={makeCatalog({
          devices: [protocol === 'simulator'
            ? { id: 'sim-2', protocol, enabled: false }
            : { id: 'sim-2', protocol, enabled: false, modbus: { unitId: 1, host: '127.0.0.1', port: 502 } }],
        })}
        values={{}}
        drift
        driftCount={0}
        driftPending={false}
        onDriftChange={() => {}}
        onOpenDevice={() => {}}
        onClose={() => {}}
        onNotify={() => {}}
      />,
    )
    expect(html).toContain('0 个变量参与')
    expect(html).toContain('sim-2')
    expect(html).toContain('已暂停采集')
    expect(html).toContain('管理数据源')
  })

  it('仿真面板显示类型短名和已有的 ADS 原始类型，保留用户名称', () => {
    const html = renderToStaticMarkup(
      <SimulatorDrawer
        tags={[
          { id: 'A', name: 'float32 温度', dataType: 'float32', deviceId: 'sim', access: 'ro' },
          {
            id: 'B', name: '转速', dataType: 'float64', deviceId: 'plc', access: 'ro',
            address: { ads: { symbolPath: 'GVL.Speed', rawType: 'LREAL' } },
          },
        ]}
        values={{}}
        drift={false}
        driftPending={false}
        onDriftChange={() => {}}
        onClose={() => {}}
        onNotify={() => {}}
      />,
    )
    expect(html).toContain('>float32 温度</span>')
    expect(html).toContain('>float</span>')
    expect(html).toContain('>double · LREAL</span>')
  })

  it('shows unknown feedback without a false indication and only allows editing inputs to calculated signals', () => {
    const props = baseProps({
      tags: [
        { id: 'line', name: '合位', dataType: 'bool', deviceId: 'sim', access: 'ro' },
        { id: 'alarm', name: '合位冲突', dataType: 'bool', deviceId: 'sim', access: 'ro', derived: { op: 'allTrue', inputs: ['line'] } },
        { id: 'voltage', name: '电压', dataType: 'float32', deviceId: 'sim', access: 'ro', format: '0.0', unit: 'V' },
      ],
      values: {
        line: { id: 'line', value: false, quality: 'bad', tsMs: 1 },
        voltage: { id: 'voltage', value: 398.54321, quality: 'simulated', tsMs: 1 },
      },
    })
    const html = renderToStaticMarkup(<SimulatorDrawer {...props} />)
    expect(html).not.toContain('FALSE')
    expect(html).toContain('aria-pressed="mixed"')
    expect(html).toContain('自动计算')
    expect(html).toContain('>398.5 V</span>')
    const tree = renderer.render(() => SimulatorDrawer(props))
    const calculated = findElement<{ disabled?: boolean }>(tree,
      el => el.type === 'button' && el.props['aria-label'] === '切换 alarm 的仿真值')
    expect(calculated?.props.disabled).toBe(true)
  })

  it('renders a controlled native 离线模拟 checkbox only when onOfflineChange is passed, and never mutates mode locally', () => {
    const onOfflineChange = vi.fn()
    const props = baseProps({
      offline: true,
      onOfflineChange,
      tags: [{ id: 'T1', name: '电压', dataType: 'float32', deviceId: 'sim', access: 'ro' }],
    })
    const draw = (over: Partial<DrawerProps> = {}) =>
      renderer.render(() => SimulatorDrawer({ ...props, ...over }))

    let tree = draw()
    const checkbox = findElement<{
      type?: string
      checked?: boolean
      disabled?: boolean
      'aria-label'?: string
      onChange?: (event: { currentTarget: { checked: boolean } }) => void
    }>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '离线模拟')
    expect(checkbox).toBeDefined()
    expect(checkbox!.props.type).toBe('checkbox')
    expect(checkbox!.props.checked).toBe(true)
    expect(checkbox!.props.disabled).toBe(false)

    // 仅通知外部回调，不自行改动 checked。
    checkbox!.props.onChange!({ currentTarget: { checked: false } })
    expect(onOfflineChange).toHaveBeenCalledExactlyOnceWith(false)
    tree = draw()
    const stillChecked = findElement<{ checked?: boolean }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '离线模拟',
    )
    expect(stillChecked!.props.checked).toBe(true)

    // sourceBusy 时禁用且不触发回调。
    tree = draw({ sourceBusy: true })
    const busyCheckbox = findElement<{
      disabled?: boolean
      onChange?: (event: { currentTarget: { checked: boolean } }) => void
    }>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '离线模拟')
    expect(busyCheckbox!.props.disabled).toBe(true)
    busyCheckbox!.props.onChange!({ currentTarget: { checked: false } })
    expect(onOfflineChange).toHaveBeenCalledTimes(1)

    // 不传 onOfflineChange（个人仿真工程）：不显示离线模拟复选框，仍保留完整仿真编辑能力。
    const personalHtml = renderToStaticMarkup(
      <SimulatorDrawer
        {...baseProps({
          tags: [{ id: 'T1', name: '电压', dataType: 'float32', deviceId: 'sim', access: 'ro' }],
        })}
      />,
    )
    expect(personalHtml).not.toContain('aria-label="离线模拟"')
    expect(personalHtml).toContain('模拟遥测微波动')
    expect(personalHtml).toContain('电压')
    expect(personalHtml).toContain('应用')
  })

  it('shows clear field mode status (paused vs live), hides simulation editors, and blocks any live write when offline=false', () => {
    const setSimulatorTag = vi.spyOn(apiClient, 'setSimulatorTag')
    const onOfflineChange = vi.fn()
    const onDriftChange = vi.fn()
    const onOpenDevice = vi.fn()
    const catalog = makeCatalog({
      live: true,
      devices: [
        { id: 'plc-demo', protocol: 's7', enabled: false, s7: { cpu: 'S7-1500', host: '10.0.0.1', rack: 0, slot: 1 } },
      ],
    })
    const sampleTags: TagDefinition[] = [
      { id: 'S1.QF1', name: '主断路器', group: 'line-a/incoming', dataType: 'bool', deviceId: 'plc-demo', access: 'ro' },
      { id: 'S1.U', name: '母线电压', group: 'line-a/incoming', dataType: 'float32', deviceId: 'plc-demo', access: 'ro' },
    ]

    const pausedHtml = renderToStaticMarkup(
      <SimulatorDrawer
        {...baseProps({
          offline: false,
          fieldPaused: true,
          onOfflineChange,
          onDriftChange,
          onOpenDevice,
          controlCatalog: catalog,
          tags: sampleTags,
          values: { 'S1.QF1': { id: 'S1.QF1', value: true, quality: 'good', tsMs: 1 } },
        })}
      />,
    )
    expect(pausedHtml).toContain('aria-label="离线模拟"')
    expect(pausedHtml).not.toContain('checked=""')
    expect(pausedHtml).toContain('现场模式')
    expect(pausedHtml).toContain('采集已暂停')
    expect(pausedHtml).toContain('plc-demo')
    expect(pausedHtml).toContain('管理数据源')
    expect(pausedHtml).not.toContain('模拟遥测微波动')
    expect(pausedHtml).not.toContain('hmi-switch')
    expect(pausedHtml).not.toContain('hmi-sim-row')
    expect(pausedHtml).not.toContain('hmi-quality-btn')
    expect(pausedHtml).not.toContain('写入数值')
    expect(pausedHtml).not.toContain('搜索仿真变量')

    const runningHtml = renderToStaticMarkup(
      <SimulatorDrawer
        {...baseProps({
          offline: false,
          fieldPaused: false,
          onOfflineChange,
          onDriftChange,
          controlCatalog: makeCatalog({
            live: true,
            devices: [
              { id: 'plc-live', protocol: 's7', enabled: true, s7: { cpu: 'S7-1500', host: '10.0.0.2', rack: 0, slot: 1 } },
            ],
          }),
          tags: sampleTags,
        })}
      />,
    )
    expect(runningHtml).toContain('现场模式')
    expect(runningHtml).toContain('已启用现场数据源')
    expect(runningHtml).not.toContain('已连接现场源')
    expect(runningHtml).not.toContain('实时采集')
    expect(runningHtml).not.toContain('采集已暂停')
    expect(runningHtml).not.toContain('模拟遥测微波动')

    // 交互检查：在现场模式下可以勾选「离线模拟」与打开数据源管理，绝不调用仿真写接口。
    const tree = renderer.render(() => SimulatorDrawer(baseProps({
      offline: false,
      fieldPaused: true,
      onOfflineChange,
      onDriftChange,
      onOpenDevice,
      controlCatalog: catalog,
      tags: sampleTags,
    })))
    const checkbox = findElement<{ onChange?: (e: { currentTarget: { checked: boolean } }) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '离线模拟',
    )
    checkbox!.props.onChange!({ currentTarget: { checked: true } })
    expect(onOfflineChange).toHaveBeenCalledExactlyOnceWith(true)

    const manageBtn = findElement<{ onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && textOf(el.props.children as ReactNode) === '管理数据源',
    )
    manageBtn!.props.onClick!()
    expect(onOpenDevice).toHaveBeenCalledExactlyOnceWith('plc-demo')
    expect(setSimulatorTag).not.toHaveBeenCalled()
    expect(onDriftChange).not.toHaveBeenCalled()
  })

  it('compresses multiple paused sources into one summary strip with expandable per-device actions', () => {
    const onOpenDevice = vi.fn()
    const props = baseProps({
      onOpenDevice,
      simulationValues: { 'T.PLC': 12.5 },
      controlCatalog: makeCatalog({
        devices: [
          { id: 'plc-demo', protocol: 's7', enabled: false, s7: { cpu: 'S7-1500', host: '10.0.0.1', rack: 0, slot: 1 } },
          { id: 'unwired-demo', protocol: 'simulator', enabled: false },
        ],
      }),
      tags: [
        { id: 'T.PLC', name: 'PLC 电流', dataType: 'float32', deviceId: 'plc-demo', access: 'ro' },
        { id: 'T.UNWIRED', name: '占位测点', dataType: 'float32', deviceId: 'unwired-demo', access: 'ro' },
      ],
    })
    const draw = () => renderer.render(() => SimulatorDrawer(props))

    let tree = draw()
    const notices = findAllElements(tree, (el) => el.props.className === 'hmi-sim-notice')
    expect(notices).toHaveLength(1)
    const summaryText = textOf(notices[0] as unknown as ReactNode)
    expect(summaryText).toContain('2 个数据源已暂停采集')
    expect(summaryText).not.toContain('plc-demo')
    expect(summaryText).not.toContain('unwired-demo')

    // 展开明细后可直达任意单个暂停数据源。
    const detailToggle = findElement<{ onClick?: () => void; 'aria-expanded'?: boolean }>(
      tree,
      (el) => el.type === 'button' && el.props['aria-label'] === '展开已暂停数据源明细',
    )
    expect(detailToggle?.props['aria-expanded']).toBe(false)
    detailToggle!.props.onClick!()
    tree = draw()
    expect(textOf(tree)).toContain('plc-demo')
    expect(textOf(tree)).toContain('unwired-demo')
    expect(textOf(tree)).toContain('使用独立仿真数据')

    const manageSecond = findElement<{ onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && el.props['aria-label'] === '管理数据源 unwired-demo',
    )
    expect(manageSecond).toBeDefined()
    manageSecond!.props.onClick!()
    expect(onOpenDevice).toHaveBeenCalledExactlyOnceWith('unwired-demo')
  })

  it('supports searchable, clearable single-line group selector with exact raw names, long paths, ungrouped, and dynamic group changes', () => {
    const rawTags: TagDefinition[] = [
      { id: 'S1.LineA.QF1', name: 'LineA 断路器', group: 'line-a/incoming', dataType: 'bool', deviceId: 'sim', access: 'ro' },
      { id: 'S2.PA.U', name: '功率表电压', group: 'plant-east/line-west/MeterInput', dataType: 'float32', deviceId: 'sim', access: 'ro' },
      { id: 'S3.SPACED', name: '带空格组测点', group: ' custom / raw-group ', dataType: 'float32', deviceId: 'sim', access: 'ro' },
      { id: 'S4.NAMED_UNGROUPED', name: '同名分组测点', group: '未分组', dataType: 'bool', deviceId: 'sim', access: 'ro' },
      { id: 'S5.NO_GROUP', name: '真实未分组测点', dataType: 'float32', deviceId: 'sim', access: 'ro' },
    ]
    const draw = (tags: readonly TagDefinition[] = rawTags) =>
      renderer.render(() => SimulatorDrawer(baseProps({ tags })))

    // 默认折叠，不平铺满屏分组按钮。
    let tree = draw()
    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeUndefined()
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(5)

    // 展开单行分组选择器。
    const trigger = () => findElement<{
      'aria-label'?: string
      'aria-expanded'?: boolean
      onClick?: () => void
    }>(tree, (el) => el.type === 'button' && el.props.className === 'hmi-sim-group__trigger')
    expect(trigger()!.props['aria-expanded']).toBe(false)
    trigger()!.props.onClick!()
    tree = draw()
    expect(trigger()!.props['aria-expanded']).toBe(true)

    // 在分组选择器内搜索长路径。
    const groupSearch = () => findElement<{
      value?: string
      onChange?: (event: { target: { value: string } }) => void
      onKeyDown?: (event: { key: string; preventDefault: () => void; stopPropagation?: () => void }) => void
    }>(tree, (el) => el.type === 'input' && el.props['aria-label'] === '搜索分组')
    groupSearch()!.props.onChange!({ target: { value: 'Meter' } })
    tree = draw()

    const options = () => findAllElements<{
      role?: string
      'data-group-kind'?: string
      'aria-selected'?: boolean
      onClick?: () => void
    }>(tree, (el) => el.type === 'button' && el.props.role === 'option')
    expect(options()).toHaveLength(1)
    expect(textOf(options()[0].props as unknown as ReactNode)).toBe('')
    // textOf 按钮子节点应完整保留原始长路径文本（无字符丢失）。
    expect(textOf((options()[0] as unknown as { props: { children?: ReactNode } }).props.children)).toContain(
      'plant-east/line-west/MeterInput',
    )

    // 选中长路径分组后仅展示该分组变量。
    options()[0].props.onClick!()
    tree = draw()
    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeUndefined()
    const filteredRows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    expect(filteredRows).toHaveLength(1)
    expect(textOf(filteredRows[0] as unknown as ReactNode)).toContain('S2.PA.U')

    // 使用单行清除按钮恢复全部分组。
    const clearBtn = findElement<{ onClick?: () => void }>(
      tree,
      (el) => el.type === 'button' && el.props['aria-label'] === '清除分组筛选',
    )
    expect(clearBtn).toBeDefined()
    clearBtn!.props.onClick!()
    tree = draw()
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(5)

    // 精确区分字面名为「未分组」的原始分组与真实未分组测点。
    trigger()!.props.onClick!()
    tree = draw()
    const rawUngroupedGroupOpt = options().find((el) =>
      el.props['data-group-kind'] === 'group' &&
      textOf((el as unknown as { props: { children?: ReactNode } }).props.children).includes('未分组'),
    )
    const realUngroupedOpt = options().find((el) => el.props['data-group-kind'] === 'ungrouped')
    expect(rawUngroupedGroupOpt).toBeDefined()
    expect(realUngroupedOpt).toBeDefined()

    realUngroupedOpt!.props.onClick!()
    tree = draw()
    let currentRows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    expect(currentRows).toHaveLength(1)
    expect(textOf(currentRows[0] as unknown as ReactNode)).toContain('S5.NO_GROUP')

    // 选中带空格的精确原始分组名，再模拟工程点表更新移除该分组 -> 自动回退到全部分组。
    trigger()!.props.onClick!()
    tree = draw()
    const spacedOpt = options().find((el) =>
      textOf((el as unknown as { props: { children?: ReactNode } }).props.children).includes(' custom / raw-group '),
    )
    expect(spacedOpt).toBeDefined()
    spacedOpt!.props.onClick!()
    tree = draw()
    currentRows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    expect(currentRows).toHaveLength(1)
    expect(textOf(currentRows[0] as unknown as ReactNode)).toContain('S3.SPACED')

    // 点表变更：移除了 ' custom / raw-group ' 分组。
    const updatedTags = rawTags.filter((tag) => tag.id !== 'S3.SPACED')
    tree = draw(updatedTags)
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(4)

    // 同名分组后续再次回归，也不应误恢复旧选态。
    tree = draw(rawTags)
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(5)

    // 选中「未分组」后，若所有变量都补齐了分组（不再有未分组变量），应自动回退到全部分组。
    trigger()!.props.onClick!()
    tree = draw(rawTags)
    options().find((el) => el.props['data-group-kind'] === 'ungrouped')!.props.onClick!()
    tree = draw(rawTags)
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(1)

    const allGroupedTags = rawTags.map((tag) => tag.group ? tag : { ...tag, group: 'line-a/incoming' })
    tree = draw(allGroupedTags)
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(5)
  })

  it('searches across variable name, exact ID, raw group name, and ungrouped', () => {
    const tags: TagDefinition[] = [
      { id: 'S1.LineA.QF1.CLOSED', name: '主进线合位', group: 'line-a/incoming', dataType: 'bool', deviceId: 'sim', access: 'ro' },
      { id: 'S2.TEMP', name: '绕组温度', group: 'line-east/CDM', dataType: 'float32', deviceId: 'sim', access: 'ro' },
      { id: 'S3.FREE', name: '独立信号', dataType: 'bool', deviceId: 'sim', access: 'ro' },
    ]
    const draw = () => renderer.render(() => SimulatorDrawer(baseProps({ tags })))
    let tree = draw()

    const setSearch = (value: string) => {
      const input = findElement<{ onChange?: (e: { target: { value: string } }) => void }>(
        tree,
        (el) => el.type === 'input' && el.props['aria-label'] === '搜索仿真变量',
      )
      input!.props.onChange!({ target: { value } })
      tree = draw()
    }

    // 按分组名搜索
    setSearch('line-east/cdm')
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(1)
    expect(textOf(tree)).toContain('S2.TEMP')

    // 按精确编号搜索
    setSearch('S1.LineA.QF1.CLOSED')
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(1)
    expect(textOf(tree)).toContain('主进线合位')

    // 按变量名称搜索
    setSearch('绕组温度')
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(1)
    expect(textOf(tree)).toContain('S2.TEMP')

    // 按未分组搜索
    setSearch('未分组')
    expect(findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')).toHaveLength(1)
    expect(textOf(tree)).toContain('S3.FREE')
  })

  it('supports keyboard navigation in group picker and prioritizes Esc to close picker before outer overlays/drawer', () => {
    const fakeWindow = createFakeWindow()
    let modalOpen = false
    vi.stubGlobal('window', fakeWindow)
    vi.stubGlobal('document', {
      addEventListener() {},
      removeEventListener() {},
      querySelector() { return modalOpen ? {} : null },
      getElementById() { return null },
    })

    const onClose = vi.fn()
    const tags: TagDefinition[] = [
      { id: 'A1', name: 'A点', group: 'alpha/unit-1', dataType: 'bool', deviceId: 'sim', access: 'ro' },
      { id: 'B1', name: 'B点', group: 'beta/unit-2', dataType: 'bool', deviceId: 'sim', access: 'ro' },
    ]
    const draw = () => renderer.render(() => SimulatorDrawer(baseProps({ tags, onClose })))

    let tree = draw()
    const trigger = () => findElement<{
      onClick?: () => void
      onKeyDown?: (event: { key: string; preventDefault: () => void }) => void
    }>(tree, (el) => el.type === 'button' && el.props.className === 'hmi-sim-group__trigger')

    // 键盘 ArrowDown 打开分组下拉。
    const prevent = vi.fn()
    trigger()!.props.onKeyDown!({ key: 'ArrowDown', preventDefault: prevent })
    expect(prevent).toHaveBeenCalledTimes(1)
    tree = draw()
    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeDefined()

    // 若更高层存在模态框，Esc 让位给模态框。
    modalOpen = true
    const modalEsc = fakeWindow.dispatchKey('Escape')
    expect(modalEsc.defaultPrevented).toBe(false)
    tree = draw()
    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeDefined()

    // 无模态框时，Esc 优先收起分组选择器并阻断传播，不关闭抽屉。
    modalOpen = false
    const esc = fakeWindow.dispatchKey('Escape')
    expect(esc.defaultPrevented).toBe(true)
    expect(esc.stopped).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    tree = draw()
    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeUndefined()

    // 再次打开并用 ArrowDown + Enter 选中第二个选项（alpha/unit-1）。
    trigger()!.props.onClick!()
    tree = draw()
    const groupRoot = () => findElement<{ onKeyDown?: (event: FakeKeyboardEvent) => void }>(
      tree,
      (el) => el.props.className === 'hmi-sim-group',
    )
    const groupSearch = () => findElement<{ onKeyDown?: (event: FakeKeyboardEvent) => void }>(
      tree,
      (el) => el.type === 'input' && el.props['aria-label'] === '搜索分组',
    )
    groupRoot()!.props.onKeyDown!(makeKeyEvent('ArrowDown'))
    tree = draw()
    groupSearch()!.props.onKeyDown!(makeKeyEvent('Enter'))
    tree = draw()

    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeUndefined()
    const rows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    expect(rows).toHaveLength(1)
    expect(textOf(rows[0] as unknown as ReactNode)).toContain('A1')

    // End + Enter 跳到最后一项（beta/unit-2），且组内合成 Esc 同样优先收起选择器。
    trigger()!.props.onClick!()
    tree = draw()
    groupRoot()!.props.onKeyDown!(makeKeyEvent('End'))
    tree = draw()
    const synthEsc = makeKeyEvent('Escape')
    groupRoot()!.props.onKeyDown!(synthEsc)
    expect(synthEsc.defaultPrevented).toBe(true)
    expect(synthEsc.stopped).toBe(true)
    expect(onClose).not.toHaveBeenCalled()
    tree = draw()
    expect(findElement(tree, (el) => el.props.role === 'listbox')).toBeUndefined()

    trigger()!.props.onClick!()
    tree = draw()
    groupRoot()!.props.onKeyDown!(makeKeyEvent('End'))
    tree = draw()
    groupSearch()!.props.onKeyDown!(makeKeyEvent('Enter'))
    tree = draw()
    const bRows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    expect(bRows).toHaveLength(1)
    expect(textOf(bRows[0] as unknown as ReactNode)).toContain('B1')
  })

  it('preserves protection policy, bad quality/zero values, simulator API calls, and error handling', async () => {
    const onNotify = vi.fn()
    const setSimulatorTag = vi.spyOn(apiClient, 'setSimulatorTag')
      .mockResolvedValueOnce({ id: 'NUM.ZERO', value: 0, quality: 'simulated', tsMs: 10 })
      .mockResolvedValueOnce({ id: 'NUM.ZERO', value: 0, quality: 'bad', tsMs: 11 })
      .mockRejectedValueOnce(new Error('network down'))

    const tags: TagDefinition[] = [
      { id: 'CMD.LOCKED', name: '联锁合闸', dataType: 'bool', deviceId: 'sim', access: 'rw', interlocks: ['ILK.1'] },
      { id: 'NUM.ZERO', name: '零值电流', dataType: 'float64', deviceId: 'sim', access: 'ro', unit: 'A' },
      { id: 'BAD.TAG', name: '断线温度', dataType: 'float32', deviceId: 'sim', access: 'ro', unit: '℃' },
    ]
    const values: Record<string, TagRuntimeValue> = {
      'CMD.LOCKED': { id: 'CMD.LOCKED', value: false, quality: 'simulated', tsMs: 1 },
      'NUM.ZERO': { id: 'NUM.ZERO', value: 0, quality: 'good', tsMs: 1 },
      'BAD.TAG': { id: 'BAD.TAG', value: 25, quality: 'bad', tsMs: 1 },
    }
    const draw = () => renderer.render(() => SimulatorDrawer(baseProps({ tags, values, onNotify })))
    const tree = draw()

    // 静态渲染核对：保护策略徽章、精确编号、零值与坏质量占位 ----。
    const html = renderToStaticMarkup(<SimulatorDrawer {...baseProps({ tags, values, onNotify })} />)
    expect(html).toContain('请从画面操作')
    expect(html).toContain('CMD.LOCKED')
    expect(html).toContain('NUM.ZERO')
    expect(html).toContain('>0 A</span>')
    expect(html).toContain('>----</span>')

    // 保护策略测点的开关与质量按钮均为禁用。
    const rows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    const protectedSwitch = findElement<{ disabled?: boolean }>(
      rows[0] as unknown as ReactNode,
      (el) => el.type === 'button' && String(el.props.className ?? '').includes('hmi-switch'),
    )
    expect(protectedSwitch!.props.disabled).toBe(true)

    // 零值测点：拒绝空串/非法数值，合法提交 '0' 调用 setSimulatorTag。
    const zeroEntry = findElement<ComponentProps<typeof ValueEntry>>(
      rows[1] as unknown as ReactNode,
      (el) => el.type === ValueEntry,
    )
    expect(zeroEntry!.props.initial).toBe('0')
    expect(await zeroEntry!.props.onSubmit('   ')).toBe(false)
    expect(await zeroEntry!.props.onSubmit('not-a-number')).toBe(false)
    expect(onNotify).toHaveBeenCalledWith('请输入合法数值', 'warn')
    expect(setSimulatorTag).not.toHaveBeenCalled()

    expect(await zeroEntry!.props.onSubmit('0')).toBe(true)
    expect(setSimulatorTag).toHaveBeenNthCalledWith(1, { tagId: 'NUM.ZERO', value: 0 })
    expect(onNotify).not.toHaveBeenCalledWith(expect.anything(), 'success')
    expect(textOf(draw())).toContain('已更新')

    // 切换质量戳调用仿真接口，且失败时给出错误提示并释放 busy。
    const qualityBtns = findAllElements<{ 'data-quality'?: string; onClick?: () => void }>(
      rows[1] as unknown as ReactNode,
      (el) => el.type === 'button' && el.props.className === 'hmi-quality-btn',
    )
    const badBtn = qualityBtns.find((btn) => btn.props['data-quality'] === 'bad')!
    badBtn.props.onClick!()
    await flush()
    expect(setSimulatorTag).toHaveBeenNthCalledWith(2, { tagId: 'NUM.ZERO', quality: 'bad' })

    const goodBtn = qualityBtns.find((btn) => btn.props['data-quality'] === 'good')!
    goodBtn.props.onClick!()
    await flush()
    expect(setSimulatorTag).toHaveBeenNthCalledWith(3, { tagId: 'NUM.ZERO', quality: 'good' })
    expect(onNotify).toHaveBeenCalledWith('仿真写入失败：network down', 'error')
  })

  it('supports bool toggles, string submissions, unverified catalog protection, and safe live read-only when onOfflineChange is absent', async () => {
    const onNotify = vi.fn()
    const setSimulatorTag = vi.spyOn(apiClient, 'setSimulatorTag')
      .mockResolvedValueOnce({ id: 'SW.1', value: true, quality: 'simulated', tsMs: 20 })
      .mockResolvedValueOnce({ id: 'STR.1', value: 'READY', quality: 'simulated', tsMs: 21 })

    const tags: TagDefinition[] = [
      { id: 'SW.1', name: '状态开关', dataType: 'bool', deviceId: 'sim', access: 'ro' },
      { id: 'STR.1', name: '运行模式文本', dataType: 'string', deviceId: 'sim', access: 'ro' },
      { id: 'RW.UNVERIFIED', name: '未核验命令', dataType: 'bool', deviceId: 'sim', access: 'rw' },
    ]
    const values: Record<string, TagRuntimeValue> = {
      'SW.1': { id: 'SW.1', value: false, quality: 'simulated', tsMs: 1 },
      'STR.1': { id: 'STR.1', value: 'INIT', quality: 'good', tsMs: 1 },
      'RW.UNVERIFIED': { id: 'RW.UNVERIFIED', value: false, quality: 'simulated', tsMs: 1 },
    }
    const tree = renderer.render(() => SimulatorDrawer(baseProps({
      tags,
      values,
      controlCatalog: makeCatalog({ verified: false }),
      onNotify,
    })))

    const rows = findAllElements(tree, (el) => el.props.className === 'hmi-sim-row')
    const boolSwitch = findElement<{ disabled?: boolean; onClick?: () => void }>(
      rows[0] as unknown as ReactNode,
      (el) => el.type === 'button' && String(el.props.className ?? '').includes('hmi-switch'),
    )
    expect(boolSwitch!.props.disabled).toBe(false)
    boolSwitch!.props.onClick!()
    await flush()
    expect(setSimulatorTag).toHaveBeenNthCalledWith(1, { tagId: 'SW.1', value: true })

    const strEntry = findElement<ComponentProps<typeof ValueEntry>>(
      rows[1] as unknown as ReactNode,
      (el) => el.type === ValueEntry,
    )
    expect(strEntry!.props.kind).toBe('string')
    expect(await strEntry!.props.onSubmit('READY')).toBe(true)
    expect(setSimulatorTag).toHaveBeenNthCalledWith(2, { tagId: 'STR.1', value: 'READY' })

    // verified === false 时所有可写命令必须保护禁用。
    const unverifiedSwitch = findElement<{ disabled?: boolean }>(
      rows[2] as unknown as ReactNode,
      (el) => el.type === 'button' && String(el.props.className ?? '').includes('hmi-switch'),
    )
    expect(unverifiedSwitch!.props.disabled).toBe(true)
    expect(textOf(rows[2] as unknown as ReactNode)).toContain('请从画面操作')

    // offline=false 且未传 onOfflineChange：既无越权切换复选框，也不渲染任何仿真写入控件。
    const liveNoSwitchHtml = renderToStaticMarkup(
      <SimulatorDrawer {...baseProps({ offline: false, fieldPaused: false, tags, values })} />,
    )
    expect(liveNoSwitchHtml).not.toContain('aria-label="离线模拟"')
    expect(liveNoSwitchHtml).toContain('现场模式')
    expect(liveNoSwitchHtml).not.toContain('hmi-sim-row')
    expect(liveNoSwitchHtml).not.toContain('模拟遥测微波动')
  })

  it('keeps ValueEntry user draft intact across external runtime ticks and clears only after successful submit or Esc', async () => {
    const entryRenderer = createHookRenderer()
    const onSubmit = vi.fn<(_: string) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)

    const draw = (initial: string) => entryRenderer.render(() => ValueEntry({
      kind: 'number',
      initial,
      unit: 'V',
      disabled: false,
      onSubmit,
    }))

    try {
      let tree = draw('220.0')
      const input = () => findElement<{
        value?: string
        onChange?: (e: { target: { value: string } }) => void
        onKeyDown?: (e: FakeKeyboardEvent) => void
      }>(tree, (el) => el.type === 'input')
      const applyBtn = () => findElement<{ onClick?: () => void }>(tree, (el) => el.type === 'button')

      expect(input()!.props.value).toBe('220.0')

      // 用户输入草稿期间，外部遥测微波动刷新 initial 不得打断或覆盖用户输入。
      input()!.props.onChange!({ target: { value: '235.5' } })
      tree = draw('221.4')
      expect(input()!.props.value).toBe('235.5')

      // 提交失败时保留草稿便于修正重试。
      applyBtn()!.props.onClick!()
      await flush()
      tree = draw('221.4')
      expect(onSubmit).toHaveBeenNthCalledWith(1, '235.5')
      expect(input()!.props.value).toBe('235.5')

      // 提交成功后恢复跟踪实时值。
      applyBtn()!.props.onClick!()
      await flush()
      tree = draw('235.5')
      expect(onSubmit).toHaveBeenNthCalledWith(2, '235.5')
      expect(input()!.props.value).toBe('235.5')

      // 编辑后按 Esc 放弃未提交草稿。
      input()!.props.onChange!({ target: { value: '999' } })
      tree = draw('235.5')
      expect(input()!.props.value).toBe('999')
      const esc = makeKeyEvent('Escape')
      input()!.props.onKeyDown!(esc)
      expect(esc.defaultPrevented).toBe(true)
      expect(esc.stopped).toBe(true)
      tree = draw('235.5')
      expect(input()!.props.value).toBe('235.5')
    } finally {
      entryRenderer.unmount()
    }
  })

  it('splits long group paths losslessly and keeps dedicated CSS token-pure and height-bounded', () => {
    expect(splitGroupPath('line-west/MeterInput')).toEqual({
      prefix: 'line-west/',
      leaf: 'MeterInput',
    })
    expect(splitGroupPath('a/b/c/d')).toEqual({ prefix: 'a/b/c/', leaf: 'd' })
    expect(splitGroupPath('plain-group')).toEqual({ prefix: '', leaf: 'plain-group' })
    expect(splitGroupPath('/leading')).toEqual({ prefix: '', leaf: '/leading' })
    expect(splitGroupPath('trailing/')).toEqual({ prefix: '', leaf: 'trailing/' })

    const css = readFileSync(new URL('./simulatorDrawer.css', import.meta.url), 'utf8')
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(stripped).not.toMatch(/(#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\()/i)
    expect(stripped).not.toMatch(/\b(-webkit-)?backdrop-filter\s*:|\b(linear|radial)-gradient\s*\(/i)
    expect(stripped).toContain("[data-hmi-theme='control-dark']")
    expect(stripped).toContain('.hmi-sim-group__popover')
    expect(stripped).toMatch(/\.hmi-sim-group__popover\s*\{[^}]*max-height:\s*min\(/s)
  })
})
