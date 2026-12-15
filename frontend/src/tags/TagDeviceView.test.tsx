import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import type { DeviceStatusResponse } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { realtimeStore } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'
import { createHookRenderer, findElement } from '../test/renderHooks'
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
    expect(html).toContain('倍福 TwinCAT 通过实际 Modbus 映射表通信')
    expect(html).toContain('变量名不等于寄存器地址')
    expect(html).toContain('保存后，上位机服务才会按新配置读取')
  })

  it('renders protocol labels and endpoints without adding a fake protocol', () => {
    const html = markup('sim-1')
    expect(html).toContain('模拟器')
    expect(html).toContain('西门子 S7')
    expect(html).toContain('Modbus TCP')
    expect(html).toContain('本地模拟')
    expect(html).not.toContain('OPC UA')
    expect(html).not.toContain('ADS')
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
    expect(html).toContain('新增设备')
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
    expect(html).toContain('PLC 心跳防停机监视（可选）')
    expect(html).toContain('当连接正常但 PLC 心跳信号超过设定时间不变时自动判定数据失效')
    const options = /<select[^>]*aria-label="PLC 心跳信号"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? ''
    expect(options).toContain('<option value="MB.Heartbeat" selected="">MB.Heartbeat · PLC 心跳</option>')
    expect(options).not.toContain('MB.WriteOnly')
    expect(html).toContain('value="3000"')
    expect(html).toContain('整数 500–300000，推荐 3000')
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
    const options = /<select[^>]*aria-label="PLC 心跳信号"[^>]*>([\s\S]*?)<\/select>/.exec(html)?.[1] ?? ''
    expect(options).toContain('<option value="pulse">pulse · 无空格心跳</option>')
    expect(options).toContain('<option value=" pulse " selected=""> pulse  · 带空格心跳</option>')
    expect(options).not.toContain('当前引用无效')
    expect(html).not.toContain('当前心跳信号不在本设备的可读信号中')

    props.tags = props.tags.filter((tag) => tag.id !== ' pulse ')
    const invalidHtml = renderToStaticMarkup(<TagDeviceView {...props} />)
    expect(invalidHtml).toContain('<option value=" pulse " selected=""> pulse （当前引用无效）</option>')
    expect(invalidHtml).toContain('当前心跳信号不在本设备的可读信号中')
  })

  it('shows the PLC heartbeat block for Modbus RTU too', () => {
    const props = viewProps('rtu-1')
    props.devices = [{
      id: 'rtu-1', protocol: 'modbus-rtu', enabled: true, pollIntervalMs: 1000,
      modbus: { serialPort: 'COM1', baudRate: 9600, unitId: 1, dataBits: 8, parity: 'none', stopBits: 1 },
    }]
    props.tags = []
    const html = renderToStaticMarkup(<TagDeviceView {...props} />)
    expect(html).toContain('PLC 心跳防停机监视（可选）')
    expect(html).toContain('placeholder="COM1"')
    expect(html).toContain('<option value="" selected="">不启用</option>')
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
    expect(page.html()).toContain('data-state="stale">PLC 心跳停滞')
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
    (element) => typeof element.type === 'function' && typeof element.props.onEdited === 'function',
  )!
  const form = () => {
    const node = formNode()
    return editor.render(() => (node.type as (props: FormProps) => ReactElement)(node.props))
  }
  const heartbeatSelect = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree,
    (element) => element.type === 'select' && element.props['aria-label'] === 'PLC 心跳信号',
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
    expect(renderToStaticMarkup(form())).toContain('500–300000')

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
    (element) => typeof element.type === 'function' && typeof element.props.onEdited === 'function',
  )!
  const form = () => {
    const node = formNode()
    return editor.render(() => (node.type as (props: FormProps) => ReactElement)(node.props))
  }
  const heartbeatSelect = (tree: ReactElement) => findElement<{ value: string; onChange: (event: unknown) => void }>(
    tree,
    (element) => element.type === 'select' && element.props['aria-label'] === 'PLC 心跳信号',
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
    expect(page.html()).toContain('data-state="connected">正常')
    expect(page.html()).toContain('浏览器已连接上位机服务')
    expect(page.html()).toContain('现场数据 · 只读')

    hostInput(form()).onChange({ target: { value: '127.0.0.2' } })
    expect(page.html()).toContain('草稿未保存')
    expect(page.html()).not.toContain('data-state="connected"')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(hostInput(form()).value).toBe('127.0.0.2')
    expect(page.html()).not.toContain('data-state="retrying"')

    findElement<{ onClick: () => void }>(form(), (element) => element.props.children === '重置')!.props.onClick()
    expect(hostInput(form()).value).toBe('192.168.1.20')
    expect(page.html()).toContain('data-state="retrying">正在重试')
    expect(page.html()).toContain('连续失败 2 次')
    expect(page.html()).toContain('BCDEMO.Temp：本次未读取温度。')
    props.unsavedDeviceIds = ['meter-mb-1']
    expect(page.html()).not.toContain('BCDEMO.Temp')
    props.unsavedDeviceIds = []
    await vi.advanceTimersByTimeAsync(2_000)
    expect(page.html()).toContain('设备状态对应另一版点表')
    expect(page.html()).not.toContain('data-state="partial"')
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
    expect(page.html()).toContain('data-state="simulated">仿真')
    expect(page.html().match(/data-state="disabled">已停用/g)).toHaveLength(2)
    realtimeStore.setConnectionStatus('reconnecting')
    expect(page.html()).toContain('设备状态不可用')
    expect(page.html()).not.toContain('data-state="simulated"')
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
    expect(page.html()).not.toContain('data-state="connected"')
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
    expect(page.html()).not.toContain('data-state="connected"')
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
    expect(page.html()).toContain('data-state="connected"')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(read.mock.calls[1][0].aborted).toBe(true)
    expect(page.html()).toContain('等待上位机返回设备状态超时')
    expect(page.html()).not.toContain('data-state="connected"')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(page.html()).toContain('当前上位机服务未提供设备状态')
  } finally {
    page.dispose()
  }
})
