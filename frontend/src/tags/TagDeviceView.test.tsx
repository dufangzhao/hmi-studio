import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { AdsTestRequest, AdsTestResponse, DeviceStatusResponse } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { SectionHint } from '../components/SectionHint'
import { Tooltip } from '../components/Tooltip'
import { DataSourceStatusLight } from './DataSourceStatusLight'
import { TagDeviceView } from './TagDeviceView'
import type { TagDeviceViewProps } from './TagDeviceView'
import type { EditableDevice, EditableTag } from './tagDraft'
import { editableDevices, editableTags } from './tagFixtures'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

afterEach(() => {
  realtimeStore.setConnectionStatus('disconnected')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function viewProps(selectedId: string | null = 'meter-mb-1'): TagDeviceViewProps {
  const controller = new AbortController()
  return {
    devices: editableDevices(),
    tags: editableTags(),
    selectedId,
    mode: selectedId ? 'existing' : null,
    unsavedDeviceIds: [],
    statusSource: {
      signal: controller.signal, etag: '"v1"', observedEtag: 'v1', mode: 'simulator', paused: false,
      read: async () => ({ mode: 'simulator', tagsEtag: 'v1', devices: [] }),
    },
    busy: false,
    onSelect: () => {},
    onAdd: () => {},
    onCreate: () => {},
    onApply: () => {},
    onDelete: () => {},
    onBack: () => {},
    onCancelCreate: () => {},
  }
}

function markup(selectedId: string | null = 'meter-mb-1'): string {
  return renderToStaticMarkup(<TagDeviceView {...viewProps(selectedId)} />)
}

describe('device view', () => {
  it('puts Modbus TCP first and states the Beckhoff mapping boundary', () => {
    const html = markup()
    expect(html.indexOf('value="modbus-tcp"')).toBeLessThan(html.indexOf('value="s7"'))
    expect(html.indexOf('value="modbus-tcp"')).toBeLessThan(html.indexOf('value="simulator"'))
    expect(html).toContain('aria-label="基本参数说明"')
    expect(html).not.toContain('变量名不等于寄存器地址')
    expect(html).not.toContain('连接帮助')
    expect(html).not.toContain('保存后，上位机服务才会按新配置读取')
    expect(html).toContain('读取间隔')
  })

  it('renders protocol labels and endpoints without adding a fake protocol', () => {
    const html = markup('sim-1')
    expect(html).toContain('模拟器')
    expect(html).toContain('西门子 S7')
    expect(html).toContain('Modbus TCP')
    expect(html).toContain('<option value="beckhoff-ads">倍福 ADS</option>')
    expect(html).toContain('本地模拟')
    expect(html).not.toContain('OPC UA')
  })

  it('renders Beckhoff ADS protocol labels and endpoints in the device table', () => {
    const props = viewProps(null)
    props.devices = [
      {
        id: 'ads-plc-1', protocol: 'beckhoff-ads', enabled: false, pollIntervalMs: 1000,
        ads: {
          amsNetId: '127.0.0.1.1.1', adsPort: 851, timeoutMs: 2000,
          readBatchSize: 250, excludeSystemVars: true,
        },
      },
      {
        id: 'ads-plc-2', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
        ads: { amsNetId: 'local', adsPort: 852, targetHost: '192.168.1.30' },
      },
    ]
    props.tags = []
    const html = renderToStaticMarkup(<TagDeviceView {...props} />)
    expect(html).toContain('倍福 ADS')
    expect(html).toContain('127.0.0.1.1.1:851')
    expect(html).toContain('local:852 (192.168.1.30)')
    expect(html).not.toContain('value="beckhoff-ads"')
  })

  it('shows Modbus TCP host and station fields only for that protocol', () => {
    const html = markup('meter-mb-1')
    expect(html).toContain('主机地址')
    expect(html).toContain('站号（Unit ID）')
    expect(html).toContain('value="192.168.1.20"')
    expect(html).not.toContain('placeholder="COM1"')
    expect(html).not.toContain('波特率')
  })

  it('offers an explicit new device form with an empty host instead of a fake address', () => {
    const html = renderToStaticMarkup(
      <TagDeviceView {...viewProps(null)} mode="new" />,
    )
    expect(html).toContain('添加数据源')
    expect(html).not.toContain('连接帮助')
    expect(html).not.toContain('HmiTrial.Temp')
    expect(html).not.toContain('启用设备')
    expect(html).not.toContain('保存后，上位机服务')
    expect(html).toContain('未采集')
    expect(html).toContain('<option value="modbus-tcp" selected="">Modbus TCP</option>')
    expect(html).toContain('placeholder="192.168.1.20"')
    expect(html).not.toContain('value="192.168.1.20"')
  })

  it('shows the optional PLC heartbeat block with readable tags and saved values', () => {
    const props = viewProps('meter-mb-1')
    props.tags = [
      ...props.tags,
      { ...props.tags[0], id: 'MB.Heartbeat', name: 'PLC 心跳', deviceId: 'meter-mb-1', access: 'ro' },
      { ...props.tags[0], id: 'MB.WriteOnly', name: '只写信号', deviceId: 'meter-mb-1', access: 'wo' },
    ]
    props.devices = props.devices.map((device): EditableDevice => device.id === 'meter-mb-1'
      ? {
          ...device,
          protocol: 'modbus-tcp',
          modbus: {
            host: '192.168.1.20', port: 502, unitId: 1,
            heartbeat: { tagId: 'MB.Heartbeat', timeoutMs: 3000 },
          },
        }
      : device)
    const html = renderToStaticMarkup(<TagDeviceView {...props} />)
    expect(html).toContain('PLC 心跳监视（可选）')
    expect(html).toContain('aria-label="PLC 心跳监视说明"')
    expect(html).not.toContain('心跳超时未变化时，上位机会将本数据源的读数标为无效')
    const options = /<select[^>]*aria-label="PLC 心跳变量"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? ''
    expect(options).toContain('<option value="MB.Heartbeat" selected="">MB.Heartbeat · PLC 心跳</option>')
    expect(options).not.toContain('MB.WriteOnly')
    expect(html).toContain('value="3000"')
    expect(html).toContain('500–300000 ms')
  })

  it('keeps heartbeat tags with leading and trailing spaces distinct from trimmed IDs', () => {
    const props = viewProps('meter-mb-1')
    props.tags = [
      ...props.tags,
      { ...props.tags[0], id: ' pulse ', name: '带空格心跳', deviceId: 'meter-mb-1', access: 'ro' },
      { ...props.tags[0], id: 'pulse', name: '无空格心跳', deviceId: 'meter-mb-1', access: 'ro' },
    ]
    props.devices = props.devices.map((device): EditableDevice => device.id === 'meter-mb-1'
      ? {
          ...device,
          protocol: 'modbus-tcp',
          modbus: {
            host: '192.168.1.20', port: 502, unitId: 1,
            heartbeat: { tagId: ' pulse ', timeoutMs: 3000 },
          },
        }
      : device)
    const html = renderToStaticMarkup(<TagDeviceView {...props} />)
    const options = /<select[^>]*aria-label="PLC 心跳变量"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? ''
    expect(options).toContain('<option value="pulse">pulse · 无空格心跳</option>')
    expect(options).toContain('<option value=" pulse " selected=""> pulse  · 带空格心跳</option>')
    expect(options).not.toContain('当前引用无效')
    expect(html).not.toContain('当前心跳变量不在本数据源的可读变量中')

    props.tags = props.tags.filter((tag) => tag.id !== ' pulse ')
    const invalidHtml = renderToStaticMarkup(<TagDeviceView {...props} />)
    expect(invalidHtml).toContain('<option value=" pulse " selected=""> pulse （当前引用无效）</option>')
    expect(invalidHtml).toContain('当前心跳变量不在本数据源的可读变量中')
  })

  it('shows the PLC heartbeat block for Modbus RTU too', () => {
    const props = viewProps('rtu-1')
    props.devices = [{
      id: 'rtu-1', protocol: 'modbus-rtu', enabled: true, pollIntervalMs: 1000,
      modbus: { serialPort: 'COM1', baudRate: 9600, unitId: 1, dataBits: 8, parity: 'none', stopBits: 1 },
    }]
    props.tags = []
    const html = renderToStaticMarkup(<TagDeviceView {...props} />)
    expect(html).toContain('PLC 心跳监视（可选）')
    expect(html).toContain('当前服务不支持「Modbus RTU」现场采集')
    expect(html).toContain('请先在「全部变量」中添加可读变量')
    expect(html).toContain('placeholder="COM1"')
    expect(html).toContain('<option value="" selected="">不启用</option>')
  })

  it('支持 S7 现场采集配置，展示 CPU 下拉、端口、超时与心跳监视', () => {
    const html = markup('plc-s7-1')
    expect(html).not.toContain('当前服务不支持「西门子 S7」现场采集')
    expect(html).toContain('aria-label="CPU / 型号"')
    expect(html).toContain('<option value="S7-1200">S7-1200</option>')
    expect(html).toContain('<option value="S7-1500">S7-1500</option>')
    expect(html).toContain('<option value="S7-200Smart">S7-200Smart</option>')
    expect(html).toContain('aria-label="S7 端口"')
    expect(html).toContain('aria-label="S7 超时（毫秒）"')
    expect(html).toContain('PLC 心跳监视（可选）')
  })
})

const liveStatus = (state: DeviceStatusResponse['devices'][number]['state'], tagsEtag = 'v1'): DeviceStatusResponse => ({
  mode: 'live', tagsEtag, devices: [{
    deviceId: 'meter-mb-1', state, lastSuccessMs: 1_700_000_000_000, failureCount: state === 'connected' ? 0 : 2,
    message: '上位机没有收到回复。',
    issues: [{ tagId: 'BCDEMO.Temp', code: 'NO_VALUE', message: '本次未读取温度。' }],
  }],
})

function mockDevicePage(props: TagDeviceViewProps) {
  if (props.statusSource.mode === 'live') {
    props.devices = props.devices.map(device => device.id === 'meter-mb-1' ? { ...device, enabled: true } : device)
  }
  const page = createHookRenderer()
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  vi.stubGlobal('document', doc)
  vi.useFakeTimers()
  realtimeStore.setConnectionStatus('connected')
  const tree = () => page.render(() => TagDeviceView(props))
  const html = () => renderToStaticMarkup(tree())
  return { doc, tree, html, dispose: () => page.unmount() }
}

it('renders the stale heartbeat state badge', async () => {
  const props = viewProps()
  props.statusSource = { ...props.statusSource, mode: 'live', read: async () => liveStatus('stale') }
  const page = mockDevicePage(props)
  try {
    page.tree()
    await Promise.resolve()
    expect(page.html()).toContain('data-tone="orange"')
  } finally {
    page.dispose()
  }
})

it('renders the PLC stopped state badge', async () => {
  const props = viewProps()
  props.statusSource = { ...props.statusSource, mode: 'live', read: async () => liveStatus('plc_stopped') }
  const page = mockDevicePage(props)
  try {
    page.tree()
    await Promise.resolve()
    expect(page.html()).toContain('程序停止')
  } finally {
    page.dispose()
  }
})

it('edits, validates and clears PLC heartbeat settings in the device form', () => {
  const props = viewProps('meter-mb-1')
  props.tags = [
    ...props.tags,
    { ...props.tags[0], id: 'MB.Heartbeat', name: 'PLC 心跳', deviceId: 'meter-mb-1', access: 'ro' },
  ]
  const applied: EditableDevice[] = []
  props.onApply = (device) => { applied.push(device) }
  const page = mockDevicePage(props)
  const editor = createHookRenderer()
  type FormProps = {
    device: EditableDevice
    tags: readonly EditableTag[]
    onApply: (device: EditableDevice) => void
    onEdited: (edited: boolean) => void
  }
  const formNode = () => findElement<FormProps>(
    page.tree(),
    (element) => typeof element.type === 'function' && typeof element.props.onCreate === 'function' && !!element.props.device,
  )!
  const form = () => {
    const node = formNode()
    return editor.render(() => (node.type as (props: FormProps) => ReactElement)(node.props))
  }
  const heartbeatSelect = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree,
    (element) => element.type === 'select' && element.props['aria-label'] === 'PLC 心跳变量',
  )!.props
  const heartbeatTimeout = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree,
    (element) => element.type === 'input' && element.props['aria-label'] === '心跳超时（毫秒）',
  )!.props
  const applyButton = (tree: ReactElement) => findElement<{ onClick: () => void }>(
    tree,
    (element) => element.type === 'button' && element.props.children === '应用修改',
  )!.props
  try {
    const initial = form()
    expect(heartbeatSelect(initial).value).toBe('')
    expect(heartbeatTimeout(initial).value).toBe('')

    heartbeatSelect(initial).onChange({ target: { value: 'MB.Heartbeat' } })
    const selected = form()
    expect(heartbeatSelect(selected).value).toBe('MB.Heartbeat')
    expect(heartbeatTimeout(selected).value).toBe('3000')

    heartbeatTimeout(selected).onChange({ target: { value: '499' } })
    applyButton(form()).onClick()
    expect(applied).toHaveLength(0)
    expect(renderToStaticMarkup(form())).toMatch(/role="alert">心跳超时时间需在 500–300000/)

    heartbeatTimeout(form()).onChange({ target: { value: '5000' } })
    applyButton(form()).onClick()
    expect(applied).toHaveLength(1)
    expect(applied[0].modbus?.heartbeat).toEqual({ tagId: 'MB.Heartbeat', timeoutMs: 5000 })

    heartbeatSelect(form()).onChange({ target: { value: '' } })
    const cleared = form()
    expect(heartbeatSelect(cleared).value).toBe('')
    expect(heartbeatTimeout(cleared).value).toBe('')
    applyButton(cleared).onClick()
    expect(applied).toHaveLength(2)
    expect(applied[1].modbus).not.toHaveProperty('heartbeat')
  } finally {
    editor.unmount()
    page.dispose()
  }
})

it('keeps a heartbeat tag with leading and trailing spaces verbatim when selected and applied', () => {
  const props = viewProps('meter-mb-1')
  props.tags = [
    ...props.tags,
    { ...props.tags[0], id: ' pulse ', name: '带空格心跳', deviceId: 'meter-mb-1', access: 'ro' },
    { ...props.tags[0], id: 'pulse', name: '无空格心跳', deviceId: 'meter-mb-1', access: 'ro' },
  ]
  const applied: EditableDevice[] = []
  props.onApply = (device) => { applied.push(device) }
  const page = mockDevicePage(props)
  const editor = createHookRenderer()
  type FormProps = {
    device: EditableDevice
    tags: readonly EditableTag[]
    onApply: (device: EditableDevice) => void
    onEdited: (edited: boolean) => void
  }
  const formNode = () => findElement<FormProps>(
    page.tree(),
    (element) => typeof element.type === 'function' && typeof element.props.onCreate === 'function' && !!element.props.device,
  )!
  const form = () => {
    const node = formNode()
    return editor.render(() => (node.type as (props: FormProps) => ReactElement)(node.props))
  }
  const heartbeatSelect = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree,
    (element) => element.type === 'select' && element.props['aria-label'] === 'PLC 心跳变量',
  )!.props
  const applyButton = (tree: ReactElement) => findElement<{ onClick: () => void }>(
    tree,
    (element) => element.type === 'button' && element.props.children === '应用修改',
  )!.props
  try {
    heartbeatSelect(form()).onChange({ target: { value: ' pulse ' } })
    const spaced = form()
    expect(heartbeatSelect(spaced).value).toBe(' pulse ')
    expect(renderToStaticMarkup(spaced)).not.toContain('当前引用无效')
    applyButton(spaced).onClick()
    expect(applied).toHaveLength(1)
    expect(applied[0].modbus?.heartbeat).toEqual({ tagId: ' pulse ', timeoutMs: 3000 })

    heartbeatSelect(form()).onChange({ target: { value: 'pulse' } })
    const trimmed = form()
    expect(heartbeatSelect(trimmed).value).toBe('pulse')
    applyButton(trimmed).onClick()
    expect(applied).toHaveLength(2)
    expect(applied[1].modbus?.heartbeat).toEqual({ tagId: 'pulse', timeoutMs: 3000 })
  } finally {
    editor.unmount()
    page.dispose()
  }
})

it('shows only current saved status and preserves typed device parameters during status changes', async () => {
  const props = viewProps()
  const read = vi.fn()
    .mockResolvedValueOnce(liveStatus('connected'))
    .mockResolvedValueOnce(liveStatus('retrying'))
    .mockResolvedValueOnce(liveStatus('partial', 'another-version'))
  props.statusSource = { ...props.statusSource, mode: 'live', read }
  const page = mockDevicePage(props)
  const editor = createHookRenderer()
  type FormProps = { device: unknown; onEdited: (edited: boolean) => void }
  const form = () => {
    const node = findElement<FormProps>(page.tree(), (element) => typeof element.type === 'function' && !!element.props.onEdited)!
    return editor.render(() => (node.type as (props: FormProps) => ReactElement)(node.props))
  }
  const hostInput = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree, (element) => element.type === 'input' && element.props.placeholder === '192.168.1.20',
  )!.props
  try {
    page.tree()
    await Promise.resolve()
    expect(page.html()).toContain('data-tone="green"')
    expect(page.html()).not.toContain('浏览器已连接上位机服务')
    expect(page.html()).not.toContain('现场数据 · 只读')

    hostInput(form()).onChange({ target: { value: '127.0.0.2' } })
    expect(page.html()).toContain('配置尚未保存')
    expect(page.html()).not.toContain('data-tone="green"')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(hostInput(form()).value).toBe('127.0.0.2')
    expect(page.html()).not.toContain('data-tone="red"')

    findElement<{ onClick: () => void }>(form(), (element) => element.props.children === '重置')!.props.onClick()
    expect(hostInput(form()).value).toBe('192.168.1.20')
    expect(page.html()).toContain('data-tone="red"')
    expect(page.html()).not.toContain('连续失败 2 次')
    expect(page.html()).not.toContain('BCDEMO.Temp：本次未读取温度。')
    props.unsavedDeviceIds = ['meter-mb-1']
    expect(page.html()).not.toContain('BCDEMO.Temp')
    props.unsavedDeviceIds = []
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.html()).toContain('数据源状态对应另一版点表')
    expect(page.html()).not.toContain('data-tone="red"')
  } finally {
    editor.unmount()
    page.dispose()
  }
})

it('updates the older simulator with two disabled devices and invalidates data when the service disconnects', async () => {
  const props = viewProps('sim-1')
  props.statusSource.read = async () => ({
    mode: 'simulator', tagsEtag: 'v1', devices: props.devices.map((device) => ({
      deviceId: device.id, state: device.enabled ? 'simulated' : 'disabled',
      failureCount: 0, message: device.enabled ? '使用模拟数据。' : '设备已停用。', issues: [],
    })),
  })
  const page = mockDevicePage(props)
  try {
    page.tree()
    await Promise.resolve()
    expect(page.html()).toContain('data-tone="green"')
    expect(page.html().match(/data-tone="gray"/g)).toHaveLength(2)
    realtimeStore.setConnectionStatus('reconnecting')
    expect(page.html()).toContain('上位机服务连接中断')
    expect(page.html()).not.toContain('data-tone="green"')
  } finally {
    page.dispose()
  }
})

it('aborts obsolete requests on reload, confirmation, visibility, tab exit and session cancellation', async () => {
  const controller = new AbortController()
  const props = viewProps()
  const requests: { signal: AbortSignal; finish: (status: DeviceStatusResponse) => void }[] = []
  const read = vi.fn((signal: AbortSignal) =>
    new Promise<DeviceStatusResponse>((finish) => { requests.push({ signal, finish }) }))
  props.statusSource = { ...props.statusSource, mode: 'live', signal: controller.signal, read }
  const frames = vi.spyOn(wsClient, 'onFrame')
  const page = mockDevicePage(props)
  try {
    page.tree()
    await vi.advanceTimersByTimeAsync(3_000)
    expect(requests).toHaveLength(1)
    frames.mock.calls[0][0]({ type: 'project_reloaded', tsMs: 0, payload: { scope: 'tags', etag: 'v1' } })
    expect(requests[0].signal.aborted).toBe(true)
    requests[0].finish(liveStatus('connected'))
    await Promise.resolve()
    expect(page.html()).not.toContain('data-tone="green"')
    props.statusSource.paused = true
    page.tree()
    expect(requests[1].signal.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(requests).toHaveLength(2)

    props.statusSource.paused = false
    props.statusSource.observedEtag = 'v2'
    expect(page.html()).toContain('点表已更新')
    expect(requests).toHaveLength(2)
    props.statusSource.etag = '"v2"'
    page.tree()
    expect(requests).toHaveLength(3)
    page.doc.visibilityState = 'hidden'
    page.doc.dispatchEvent(new Event('visibilitychange'))
    expect(requests[2].signal.aborted).toBe(true)
    page.doc.visibilityState = 'visible'
    page.doc.dispatchEvent(new Event('visibilitychange'))
    expect(requests).toHaveLength(4)
    page.dispose()
    expect(requests[3].signal.aborted).toBe(true)
    page.tree()
    expect(requests).toHaveLength(5)
    controller.abort()
    expect(requests[4].signal.aborted).toBe(true)
    requests[4].finish(liveStatus('connected', 'v2'))
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(6_000)
    expect(requests).toHaveLength(5)
    expect(page.html()).not.toContain('data-tone="green"')
  } finally {
    page.dispose()
  }
})

it('expires a successful snapshot when the next call times out or the status endpoint becomes unavailable', async () => {
  const props = viewProps()
  const read = vi.fn<(signal: AbortSignal) => Promise<DeviceStatusResponse>>()
    .mockResolvedValueOnce(liveStatus('connected'))
    .mockImplementationOnce((signal) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    .mockRejectedValueOnce(new HmiApiError(404, undefined))
  props.statusSource = { ...props.statusSource, mode: 'live', read }
  const page = mockDevicePage(props)
  try {
    page.tree()
    await Promise.resolve()
    expect(page.html()).toContain('data-tone="green"')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(read.mock.calls[1][0].aborted).toBe(true)
    expect(page.html()).toContain('等待上位机返回数据源状态超时')
    expect(page.html()).not.toContain('data-tone="green"')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(page.html()).toContain('当前上位机服务未提供数据源状态')
  } finally {
    page.dispose()
  }
})

function adsDeviceProps(overrides: Partial<EditableDevice['ads']> = {}): TagDeviceViewProps {
  const props = viewProps('ads-plc-1')
  props.devices = [{
    id: 'ads-plc-1', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
    ads: {
      amsNetId: '127.0.0.1.1.1', adsPort: 851, targetHost: '192.168.1.30',
      timeoutMs: 2000, readBatchSize: 250, excludeSystemVars: true,
      ...overrides,
    },
  }]
  props.tags = []
  return props
}

function mountDeviceForm(props: TagDeviceViewProps) {
  const page = mockDevicePage(props)
  const editor = createHookRenderer()
  type FormProps = {
    device: EditableDevice
    tags: readonly EditableTag[]
    onApply: (device: EditableDevice) => void
    onEdited: (edited: boolean) => void
    onTestAds?: (request: AdsTestRequest, signal: AbortSignal) => Promise<AdsTestResponse>
  }
  const formNode = () => findElement<FormProps>(
    page.tree(),
    (element) => typeof element.type === 'function' && typeof element.props.onCreate === 'function' && !!element.props.device,
  )!
  const form = () => {
    const node = formNode()
    return editor.render(() => (node.type as (props: FormProps) => ReactElement)(node.props))
  }
  return {
    page,
    editor,
    form,
    html: () => renderToStaticMarkup(form()),
    dispose: () => { editor.unmount(); page.dispose() },
  }
}

const adsTestSuccess: AdsTestResponse = {
  reachable: true,
  amsNetId: '127.0.0.1.1.1',
  adsPort: 851,
  adsState: 'Run',
  rawAdsState: 5,
  deviceState: 0,
  symbolVersion: 42,
  symbolCountEstimate: 128,
  latencyMs: 15,
  diagnostic: null,
}

function buttonByText(tree: ReactElement, label: string) {
  return findElement<{ disabled?: boolean; onClick: () => void }>(
    tree,
    (element) => element.type === 'button' && [element.props.children].flat().join('') === label,
  )!.props
}

it('renders Beckhoff ADS parameters, defaults, allowlist warning and test entry', () => {
  const html = renderToStaticMarkup(<TagDeviceView {...adsDeviceProps()} />)
  expect(html).toContain('<option value="beckhoff-ads" selected="">倍福 ADS</option>')
  expect(html).toContain('倍福 ADS 通信参数')
  expect(html).toContain('aria-label="倍福 ADS 通信参数说明"')
  expect(html).not.toMatch(/连接帮助|默认 2000 ms|默认 250 条|通常可隐藏 TwinCAT 系统变量/)
  expect(html).toContain('value="127.0.0.1.1.1"')
  expect(html).toContain('value="851"')
  expect(html).toContain('value="192.168.1.30"')
  expect(html).toContain('value="2000"')
  expect(html).toContain('value="250"')
  expect(html).toContain('aria-label="每批变量数"')
  expect(html).toContain('默认隐藏系统变量')
  expect(html).not.toContain('HMI_ADS_TARGETS')
  expect(html).not.toContain('ADS_TARGET_NOT_ALLOWED')
  expect(html).toContain('只读 · 仅限获准的地址和端口')
  expect(html).toContain('测试连接')
  expect(html).toContain('当前服务不支持测试连接')
})

it('validates ADS connection fields before triggering and shows loading, reachable metrics and diagnostics', async () => {
  const props = adsDeviceProps()
  const onTestAds = vi.fn<(request: AdsTestRequest, signal: AbortSignal) => Promise<AdsTestResponse>>()
  props.onTestAds = onTestAds
  const page = mountDeviceForm(props)
  const input = (tree: ReactElement, ariaLabel: string) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree, (element) => element.type === 'input' && element.props['aria-label'] === ariaLabel,
  )!.props
  try {
    input(page.form(), 'AMS NetID').onChange({ target: { value: 'bad-netid' } })
    input(page.form(), 'ADS 端口').onChange({ target: { value: '0' } })
    input(page.form(), 'ADS 超时（毫秒）').onChange({ target: { value: '100' } })
    const invalidForm = page.form()
    expect(buttonByText(invalidForm, '测试连接').disabled).toBe(false)
    buttonByText(invalidForm, '测试连接').onClick()
    expect(onTestAds).not.toHaveBeenCalled()
    const invalidHtml = page.html()
    expect(invalidHtml).toContain('AMS NetID 须为 local 或 6 段 0–255 的地址')
    expect(invalidHtml).toContain('ADS 端口需在 1–65535 之间')
    expect(invalidHtml).toContain('ADS 超时时间需在 200–30000 之间')

    input(page.form(), 'AMS NetID').onChange({ target: { value: 'local' } })
    input(page.form(), 'ADS 端口').onChange({ target: { value: '852' } })
    input(page.form(), 'ADS 超时（毫秒）').onChange({ target: { value: '1500' } })
    let finish!: (result: AdsTestResponse) => void
    onTestAds.mockImplementation((_request, _signal) => new Promise<AdsTestResponse>((resolve) => { finish = resolve }))
    buttonByText(page.form(), '测试连接').onClick()
    expect(onTestAds).toHaveBeenCalledTimes(1)
    expect(onTestAds.mock.calls[0][0]).toEqual({ amsNetId: 'local', adsPort: 852, timeoutMs: 1500 })
    expect(onTestAds.mock.calls[0][1]).toBeInstanceOf(AbortSignal)
    expect(onTestAds.mock.calls[0][1].aborted).toBe(false)
    const loadingHtml = page.html()
    expect(loadingHtml).toContain('正在测试 ADS 连接…')
    expect(loadingHtml).toContain('测试中…')
    expect(buttonByText(page.form(), '测试中…').disabled).toBe(true)

    finish(adsTestSuccess)
    await Promise.resolve()
    const resultHtml = page.html()
    expect(resultHtml).toContain('ADS 连接测试结果')
    expect(resultHtml).toContain('测试通过（仅本次检测）')
    expect(resultHtml).toContain('技术详情')
    expect(resultHtml).toContain('Run')
    expect(resultHtml).toContain('42')
    expect(resultHtml).toContain('128')
    expect(resultHtml).toContain('15 ms')
  } finally {
    page.dispose()
  }
})

it('shows unreachable ADS diagnostics and whitelist 403 guidance without reporting success', async () => {
  const props = adsDeviceProps()
  const onTestAds = vi.fn<(request: AdsTestRequest, signal: AbortSignal) => Promise<AdsTestResponse>>()
  props.onTestAds = onTestAds
  const page = mountDeviceForm(props)
  try {
    onTestAds.mockResolvedValueOnce({
      ...adsTestSuccess,
      reachable: false,
      adsState: null,
      rawAdsState: null,
      deviceState: null,
      symbolVersion: null,
      symbolCountEstimate: null,
      latencyMs: 30,
      diagnostic: { code: 'HMI_ADS_TIMEOUT', message: 'ADS 请求超时。' },
    })
    buttonByText(page.form(), '测试连接').onClick()
    await Promise.resolve()
    const failedHtml = page.html()
    expect(failedHtml).toContain('未连通，请检查 PLC 地址、端口与网络后重试')
    expect(failedHtml).not.toContain('连接帮助')
    expect(failedHtml).toContain('HMI_ADS_TIMEOUT')
    expect(failedHtml).toContain('ADS 请求超时')
    expect(failedHtml).toContain('30 ms')
    expect(failedHtml).not.toContain('已连通')

    const whitelistGuidance = '此连接尚未获准访问，请联系管理员'
    onTestAds.mockRejectedValueOnce(new HmiApiError(403, {
      code: 'FORBIDDEN',
      message: '当前账号无权执行该操作。',
    }))
    buttonByText(page.form(), '测试连接').onClick()
    await Promise.resolve()
    const forbiddenHtml = page.html()
    expect(forbiddenHtml).toContain('ADS 连接测试未通过')
    expect(forbiddenHtml).toContain('FORBIDDEN：当前账号无权执行该操作。')
    expect(forbiddenHtml).not.toContain(whitelistGuidance)

    onTestAds.mockRejectedValueOnce(new HmiApiError(403, {
      code: 'ADS_TARGET_NOT_ALLOWED',
      message: 'ADS 目标未列入允许读取的白名单（HMI_ADS_TARGETS）。',
    }))
    buttonByText(page.form(), '测试连接').onClick()
    await Promise.resolve()
    const deniedHtml = page.html()
    expect(deniedHtml).toContain('ADS_TARGET_NOT_ALLOWED')
    expect(deniedHtml).toContain('HMI_ADS_TARGETS')
    expect(deniedHtml).toContain(whitelistGuidance)
    expect(deniedHtml).toContain('ADS 连接测试未通过')
    expect(deniedHtml).not.toContain('连接帮助')
  } finally {
    page.dispose()
  }
})

it('aborts in-flight ADS tests on field edit, protocol switch and unmount', async () => {
  const props = adsDeviceProps()
  const pending: { signal: AbortSignal }[] = []
  props.onTestAds = (_request, signal) => new Promise<AdsTestResponse>(() => {
    pending.push({ signal })
  })
  const page = mountDeviceForm(props)
  const input = (tree: ReactElement, ariaLabel: string) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree, (element) => element.type === 'input' && element.props['aria-label'] === ariaLabel,
  )!.props
  const protocolSelect = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree, (element) => element.type === 'select' && element.props['aria-label'] === '数据源协议',
  )!.props
  try {
    buttonByText(page.form(), '测试连接').onClick()
    expect(pending).toHaveLength(1)
    expect(pending[0].signal.aborted).toBe(false)
    input(page.form(), 'AMS NetID').onChange({ target: { value: 'local' } })
    expect(pending[0].signal.aborted).toBe(true)
    expect(page.html()).not.toContain('正在测试 ADS 连接…')

    buttonByText(page.form(), '测试连接').onClick()
    expect(pending).toHaveLength(2)
    protocolSelect(page.form()).onChange({ target: { value: 'modbus-tcp' } })
    expect(pending[1].signal.aborted).toBe(true)
    expect(page.html()).not.toContain('正在测试 ADS 连接…')
    expect(page.html()).not.toContain('倍福 ADS 通信参数')

    protocolSelect(page.form()).onChange({ target: { value: 'beckhoff-ads' } })
    buttonByText(page.form(), '测试连接').onClick()
    expect(pending).toHaveLength(3)
    expect(pending[2].signal.aborted).toBe(false)
    page.dispose()
    expect(pending[2].signal.aborted).toBe(true)
  } finally {
    page.dispose()
  }
})

it('keeps PLC stopped telemetry in the light tooltip', async () => {
  const props = adsDeviceProps()
  props.statusSource = {
    ...props.statusSource,
    mode: 'live',
    read: async () => ({
      mode: 'live',
      tagsEtag: 'v1',
      devices: [{
        deviceId: 'ads-plc-1',
        state: 'plc_stopped',
        lastSuccessMs: 1_700_000_000_000,
        failureCount: 0,
        message: 'PLC 处于 Stop/Config 状态，已暂停发布新值。',
        issues: [],
        adsState: 'Stop',
        symbolVersion: 123456,
        activeHandleCount: 128,
        batchCount: 4,
        lastCycleMs: 18,
      }],
    }),
  }
  const page = mockDevicePage(props)
  try {
    page.tree()
    await Promise.resolve()
    const html = page.html()
    expect(html).toContain('data-tone="orange"')
    expect(html).toContain('程序停止')
    expect(html).not.toContain('符号版本')
    expect(html).not.toContain('123456')
    const response = await props.statusSource.read(props.statusSource.signal)
    const tooltip = DataSourceStatusLight({ device: props.devices[0], reading: response.devices[0] })
    const details = renderToStaticMarkup(tooltip.props.content)
    for (const text of ['ADS 状态 Stop', '符号版本 123456', '活动句柄数 128', '读取批次数 4', '最近采集周期 18 ms',
      '最近成功读取', '连续失败 0 次', '127.0.0.1.1.1:851']) expect(details).toContain(text)
  } finally {
    page.dispose()
  }
})

it('opens the ADS variable tree only from a saved, unedited device form', () => {
  const props = adsDeviceProps()
  const onBrowseAds = vi.fn<(deviceId: string) => void>()
  props.onBrowseAds = onBrowseAds
  const page = mountDeviceForm(props)
  const input = (tree: ReactElement, ariaLabel: string) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree, (element) => element.type === 'input' && element.props['aria-label'] === ariaLabel,
  )!.props
  try {
    const initialForm = page.form()
    expect(page.html()).toContain('从PLC读取变量（ADS）')
    expect(page.html()).not.toContain('请先点击「应用修改」再读取变量')
    expect(buttonByText(initialForm, '从PLC读取变量（ADS）').disabled).toBe(false)
    buttonByText(initialForm, '从PLC读取变量（ADS）').onClick()
    expect(onBrowseAds).toHaveBeenCalledTimes(1)
    expect(onBrowseAds).toHaveBeenCalledWith('ads-plc-1')

    input(page.form(), 'AMS NetID').onChange({ target: { value: 'local' } })
    const dirtyForm = page.form()
    expect(buttonByText(dirtyForm, '从PLC读取变量（ADS）').disabled).toBe(true)
    buttonByText(dirtyForm, '从PLC读取变量（ADS）').onClick()
    expect(onBrowseAds).toHaveBeenCalledTimes(1)
    expect(page.html()).toContain('请先点击「应用修改」再读取变量')

    findElement<{ onClick: () => void }>(dirtyForm, (element) =>
      element.type === 'button' && element.props.children === '重置')!.props.onClick()
    const resetForm = page.form()
    expect(buttonByText(resetForm, '从PLC读取变量（ADS）').disabled).toBe(false)
    expect(page.html()).not.toContain('请先点击「应用修改」再读取变量')

    props.busy = true
    const busyForm = page.form()
    expect(buttonByText(busyForm, '从PLC读取变量（ADS）').disabled).toBe(true)
    buttonByText(busyForm, '从PLC读取变量（ADS）').onClick()
    expect(onBrowseAds).toHaveBeenCalledTimes(1)
    expect(page.html()).toContain('正在保存或校验，请稍候再读取变量')
  } finally {
    page.dispose()
  }
})

it('does not show the ADS variable tree entry for a new device form', () => {
  const props = adsDeviceProps()
  props.onBrowseAds = vi.fn()
  const html = renderToStaticMarkup(<TagDeviceView {...props} mode="new" />)
  expect(html).not.toContain('从PLC读取变量（ADS）')
})

it.each([['sim-1', '暂停采集'], ['meter-mb-1', '恢复采集']])('采集和导入导出仅针对选中的 %s，修改未应用时禁用', (id, toggle) => {
  const props = { ...viewProps(id), onToggle: vi.fn(), onOpenFile: vi.fn(), onExport: vi.fn() }
  const page = mountDeviceForm(props)
  const actions = [[toggle, props.onToggle], ['导入文件', props.onOpenFile], ['导出本数据源', props.onExport]] as const
  try {
    for (const [label, callback] of actions) {
      const button = buttonByText(page.form(), label)
      expect(button.disabled).toBe(false)
      button.onClick()
      expect(callback).toHaveBeenCalledExactlyOnceWith(id)
    }
    findElement<{ onChange(event: unknown): void }>(page.form(), el =>
      el.props['aria-label'] === '读取间隔')!.props.onChange({ target: { value: '750' } })
    expect(page.html()).toContain('请先应用修改或重置表单')
    for (const [label] of actions) expect(buttonByText(page.form(), label).disabled).toBe(true)
  } finally {
    page.dispose()
  }
})

it('查看小节说明保留未保存的参数，不测试连接、不读取变量、不提交或退出向导', () => {
  vi.spyOn(React, 'useId').mockReturnValue('parameter-tip')
  vi.stubGlobal('window', new EventTarget())
  const props = { ...viewProps(null), mode: 'new' as const, onTestAds: vi.fn(), onCreate: vi.fn(), onCancelCreate: vi.fn() }
  const online = { fetchAdsSymbols: vi.fn(), previewAdsImport: vi.fn(), validate: vi.fn() }
  const page = mountDeviceForm({ ...props, online })
  Object.assign(page.page.doc, { body: { nodeType: 1 } })
  const hint = createHookRenderer()
  const section = (label: string) => findElement<React.ComponentProps<typeof SectionHint>>(page.form(),
    el => el.type === SectionHint && el.props.label === label)!.props
  try {
    expect(section('基本参数').content).toContain('变量名不等于寄存器地址')
    expect(section('PLC 心跳监视').content).toContain('定期变化的可读变量')
    for (const [label, value] of [['数据源编号', 'trial'], ['数据源协议', 'beckhoff-ads'], ['AMS NetID', 'local'], ['ADS 端口', '852']]) {
      findElement<{ onChange(event: unknown): void }>(page.form(), el =>
        el.props['aria-label'] === label)!.props.onChange({ target: { value } })
    }
    expect(section('基本参数').content).toContain('读取间隔')
    expect(section('基本参数').content).not.toContain('Modbus')
    const ads = SectionHint(section('倍福 ADS 通信参数'))!
    expect(ads.props.content).toContain('六段 AMS NetID')
    const button = () => findElement<{ onClick(event: unknown): void; 'aria-describedby'?: string }>(
      hint.render(() => Tooltip(ads.props)), el => el.type === 'button')!.props
    const event = { currentTarget: { isConnected: true, matches: () => false } }
    button().onClick(event)
    expect(button()['aria-describedby']).toBe('parameter-tip')
    button().onClick(event)
    expect(button()['aria-describedby']).toBeUndefined()
    const html = page.html()
    for (const value of ['trial', 'local', '852']) expect(html).toContain(`value="${value}"`)
    expect(html).not.toContain('连接帮助')
    expect(html).toContain('下一步：确认保存')
    expect(props.onTestAds).not.toHaveBeenCalled()
    expect(online.fetchAdsSymbols).not.toHaveBeenCalled()
    expect(online.previewAdsImport).not.toHaveBeenCalled()
    expect(online.validate).not.toHaveBeenCalled()
    expect(props.onCreate).not.toHaveBeenCalled()
    expect(props.onCancelCreate).not.toHaveBeenCalled()
  } finally {
    hint.unmount()
    page.dispose()
  }
})

it.each(['modbus-tcp', 'beckhoff-ads'] as const)('仿真工程新建 %s 时在填写参数和确认保存前提示未采集，仍可启用', protocol => {
  const props = viewProps(null)
  props.mode = 'new'
  props.onCreate = vi.fn()
  const page = mountDeviceForm(props)
  const change = (label: string, value: string) =>
    findElement<{ onChange: (event: unknown) => void }>(page.form(), el =>
      el.props['aria-label'] === label)!.props.onChange({ target: { value } })
  try {
    change('数据源编号', 'trial')
    change('数据源协议', protocol)
    if (protocol === 'beckhoff-ads') change('AMS NetID', 'local')
    else change('主机地址', '192.168.1.64')
    expect(page.html()).not.toContain('连接帮助')
    expect(page.html()).toContain('当前工程为仿真模式')
    buttonByText(page.form(), '下一步：确认保存').onClick()
    const review = page.html()
    expect(review).not.toContain('连接帮助')
    expect(review).toContain('只保存本数据源和所选变量。其他草稿保持不变。')
    expect(review).toContain('保存后不会持续读取真实 PLC 数据')
    expect(review).toContain('状态灯将保持“未采集”')
    expect(review).toContain('请在工程配置中切换到现场数据模式')
    expect(props.onCreate).not.toHaveBeenCalled()
    buttonByText(page.form(), '保存并开始采集').onClick()
    expect(props.onCreate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: 'trial', protocol, enabled: true }), [],
    )
  } finally { page.dispose() }
})

it('现场工程和模拟器数据源不提示仿真模式下未采集 PLC', () => {
  const props = viewProps(null)
  props.mode = 'new'
  props.statusSource.mode = 'live'
  const page = mountDeviceForm(props)
  try {
    expect(page.html()).not.toContain('当前工程为仿真模式')
    props.statusSource.mode = 'simulator'
    expect(page.html()).toContain('当前工程为仿真模式')
    findElement<{ onChange: (event: unknown) => void }>(page.form(), el =>
      el.props['aria-label'] === '数据源协议')!.props.onChange({ target: { value: 'simulator' } })
    expect(page.html()).not.toContain('当前工程为仿真模式')
  } finally { page.dispose() }
})

it('允许 PLC 离线时直接保存连接，取消不会创建数据源', () => {
  const props = viewProps(null)
  props.mode = 'new'
  props.onCreate = vi.fn()
  props.onCancelCreate = vi.fn()
  const page = mountDeviceForm(props)
  try {
    for (const [label, value] of [['数据源编号', 'offline'], ['主机地址', '192.168.1.64']]) {
      const input = findElement<{ onChange: (event: unknown) => void }>(page.form(), el =>
        el.type === 'input' && el.props['aria-label'] === label)!
      input.props.onChange({ target: { value } })
    }
    buttonByText(page.form(), '下一步：确认保存').onClick()
    expect(page.html()).toContain('offline · Modbus TCP')
    expect(page.html()).toContain('已选 0 个变量')
    expect(page.html()).toContain('仅保存配置')
    expect(page.html()).toContain('保存并开始采集')
    buttonByText(page.form(), '取消').onClick()
    expect(props.onCancelCreate).toHaveBeenCalledTimes(1)
    expect(props.onCreate).not.toHaveBeenCalled()
  } finally { page.dispose() }
})

it('确认保存新数据源时不再出现重建替换按钮或草稿替换说明', () => {
  const props = viewProps(null)
  props.mode = 'new'
  props.devices = props.devices.filter(device => device.id !== 'meter-mb-1')
  const page = mountDeviceForm(props)
  try {
    findElement<{ onChange: (event: unknown) => void }>(page.form(), el =>
      el.type === 'input' && el.props['aria-label'] === '数据源编号')!.props.onChange({ target: { value: 'meter-mb-1' } })
    findElement<{ onChange: (event: unknown) => void }>(page.form(), el =>
      el.type === 'select' && el.props['aria-label'] === '数据源协议')!.props.onChange({ target: { value: 'simulator' } })
    buttonByText(page.form(), '下一步：确认保存').onClick()
    const html = page.html()
    expect(html).toContain('只保存本数据源和所选变量。其他草稿保持不变。')
    expect(html).toContain('仅保存配置')
    expect(html).toContain('保存并开始采集')
    expect(html).not.toContain('替换并')
    expect(html).not.toContain('将替换刚删除的同编号数据源')
  } finally { page.dispose() }
})

it('草稿变量仍属于数据源时禁用删除，没有变量引用时允许删除', () => {
  const props = viewProps('meter-mb-1')
  const onDelete = vi.fn()
  props.onDelete = onDelete
  props.tags = [{ ...props.tags[0], id: 'MB.Tag', deviceId: 'meter-mb-1' }]
  const disabled = mountDeviceForm(props)
  try {
    const deleteButton = findElement<{ disabled?: boolean }>(disabled.form(),
      el => el.type === 'button' && el.props['aria-label'] === '删除数据源')!
    expect(deleteButton.props.disabled).toBe(true)
    expect(disabled.html()).toContain('被 1 个变量引用，不能删除')
  } finally { disabled.dispose() }

  const enabledProps = viewProps('meter-mb-1')
  const enabledDelete = vi.fn()
  enabledProps.onDelete = enabledDelete
  enabledProps.tags = []
  const enabled = mountDeviceForm(enabledProps)
  try {
    const deleteButton = findElement<{ disabled?: boolean; onClick: () => void }>(enabled.form(),
      el => el.type === 'button' && el.props['aria-label'] === '删除数据源')!
    expect(deleteButton.props.disabled).toBe(false)
    deleteButton.props.onClick()
    expect(enabledDelete).toHaveBeenCalledTimes(1)
  } finally { enabled.dispose() }
})
