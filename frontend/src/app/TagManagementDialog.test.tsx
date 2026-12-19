import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TagsVersion } from '../contracts'
import { createHookRenderer, findElement } from '../test/renderHooks'
import { TagManager, type TagManagerProps } from '../tags/TagManager'
import { TagManagementDialog } from './TagManagementDialog'

vi.mock('react', async (importOriginal) => (await import('../test/renderHooks')).mockReactHooks(await importOriginal()))

const version: TagsVersion = {
  etag: '"tags-v1"',
  tags: {
    devices: [
      {
        id: 'ads-plc-1', protocol: 'beckhoff-ads', enabled: true, pollIntervalMs: 1000,
        ads: { amsNetId: '127.0.0.1.1.1', adsPort: 851 },
      },
    ],
    tags: [],
    values: {},
  },
}

let renderer: ReturnType<typeof createHookRenderer>

beforeEach(() => { renderer = createHookRenderer() })
afterEach(() => {
  renderer.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

async function openManager(options: {
  onAccessDenied?: () => void
  signal?: AbortSignal
} = {}) {
  const onAccessDenied = options.onAccessDenied ?? vi.fn()
  const signal = options.signal ?? new AbortController().signal
  const props = {
    signal,
    dataSourceMode: 'simulator' as const,
    observedTagsEtag: null,
    tagIds: [],
    draftScreen: undefined,
    readDraftScreen: () => undefined,
    readCatalog: vi.fn(async (_active: AbortSignal) => version),
    saveCatalog: vi.fn(async (_catalog: unknown, _etag: string, _active: AbortSignal) => version),
    onAccessDenied,
    onClose: vi.fn(),
  }
  renderer.render(() => TagManagementDialog(props) as ReactElement)
  await settle()
  const tree = renderer.render(() => TagManagementDialog(props) as ReactElement) as ReactNode
  const manager = findElement<TagManagerProps>(tree, (element) => element.type === TagManager)!.props
  return { manager, onAccessDenied, props }
}

describe('TagManagementDialog ADS callbacks and 403 guard', () => {
  it('wires the ADS and TwinCAT snapshot callbacks with local signals through the dialog', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, _init?: RequestInit) => Response.json({})))
    const { manager } = await openManager()
    expect(manager.testAds).toBeTypeOf('function')
    expect(manager.fetchAdsSymbols).toBeTypeOf('function')
    expect(manager.previewAdsImport).toBeTypeOf('function')
    expect(manager.readTwinCatFiles).toBeTypeOf('function')
    expect(manager.readAdsSnapshot).toBeTypeOf('function')
    expect(manager.planModbus).toBeTypeOf('function')
    expect(manager.generateModbusCode).toBeTypeOf('function')
  })

  it.each([
    ['testAds', '/api/ads/test', { amsNetId: 'local', adsPort: 851 }],
    ['fetchAdsSymbols', '/api/ads/symbols', { amsNetId: 'local', adsPort: 851 }],
    ['previewAdsImport', '/api/tags/import/ads-preview', { deviceId: 'ads-plc-1', selectedSymbols: [] }],
    ['readAdsSnapshot', '/api/ads/snapshot', { amsNetId: 'local', adsPort: 851 }],
  ] as const)(
    'keeps the tag manager open for 403 ADS_TARGET_NOT_ALLOWED from %s',
    async (method, url, body) => {
      const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({
        code: 'ADS_TARGET_NOT_ALLOWED',
        message: '尚未授权任何 ADS 目标（请配置环境变量 HMI_ADS_TARGETS）。',
      }, { status: 403 }))
      vi.stubGlobal('fetch', fetchMock)
      const { manager, onAccessDenied, props } = await openManager()
      const local = new AbortController().signal
      const operation = manager[method] as (body: unknown, signal: AbortSignal) => Promise<unknown>
      await expect(operation(body, local)).rejects.toMatchObject({ status: 403 })
      expect(onAccessDenied).not.toHaveBeenCalled()
      expect(props.onClose).not.toHaveBeenCalled()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe(url)
      const init = fetchMock.mock.calls[0][1] as RequestInit
      expect(init.method).toBe('POST')
      expect(JSON.parse(String(init.body))).toEqual(body)
      expect(init.signal).toBeInstanceOf(AbortSignal)
    },
  )

  it('calls onAccessDenied for normal 403 from readTwinCatFiles and readAdsSnapshot, and aborts cleanly', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({
      code: 'FORBIDDEN',
      message: '权限不足',
    }, { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    const dialogController = new AbortController()
    const { manager, onAccessDenied } = await openManager({ signal: dialogController.signal })
    const tmc = new File(['<TcModuleClass/>'], 'Application.tmc')
    await expect(manager.readTwinCatFiles!([tmc], new AbortController().signal))
      .rejects.toMatchObject({ status: 403 })
    expect(onAccessDenied).toHaveBeenCalledTimes(1)
    await expect(manager.readAdsSnapshot!({ amsNetId: 'local', adsPort: 851 }, new AbortController().signal))
      .rejects.toMatchObject({ status: 403 })
    expect(onAccessDenied).toHaveBeenCalledTimes(2)

    const local = new AbortController()
    local.abort()
    await expect(manager.readTwinCatFiles!([tmc], local.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(manager.readAdsSnapshot!({ amsNetId: 'local', adsPort: 851 }, local.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(onAccessDenied).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['structured FORBIDDEN code', { code: 'FORBIDDEN', message: '权限不足' }],
    ['missing code', { message: '仅工程师或管理员可访问。' }],
  ] as const)('still calls onAccessDenied for a normal 403 (%s)', async (_, payload) => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(payload, { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    const { manager, onAccessDenied } = await openManager()
    const local = new AbortController().signal
    await expect(manager.fetchAdsSymbols!({ amsNetId: 'local', adsPort: 851 }, local))
      .rejects.toMatchObject({ status: 403 })
    expect(onAccessDenied).toHaveBeenCalledTimes(1)
    await expect(manager.previewAdsImport!({ deviceId: 'ads-plc-1', selectedSymbols: [] }, local))
      .rejects.toMatchObject({ status: 403 })
    expect(onAccessDenied).toHaveBeenCalledTimes(2)
    await expect(manager.testAds!({ amsNetId: 'local', adsPort: 851 }, new AbortController().signal))
      .rejects.toMatchObject({ status: 403 })
    expect(onAccessDenied).toHaveBeenCalledTimes(3)
  })

  it('also treats a 403 response without a JSON body as a normal access denial', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    const { manager, onAccessDenied } = await openManager()
    await expect(manager.testAds!({ amsNetId: 'local', adsPort: 851 }, new AbortController().signal))
      .rejects.toMatchObject({ status: 403 })
    expect(onAccessDenied).toHaveBeenCalledTimes(1)
  })

  it('shares the dialog AbortSignal and local AbortSignal without firing access denied on abort', async () => {
    const dialogController = new AbortController()
    let capturedSignal: AbortSignal | null | undefined
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      capturedSignal = init?.signal
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        }, { once: true })
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { manager, onAccessDenied } = await openManager({ signal: dialogController.signal })

    const pending = manager.fetchAdsSymbols!({ amsNetId: 'local', adsPort: 851 }, new AbortController().signal)
    const assertion = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(capturedSignal?.aborted).toBe(false)
    dialogController.abort()
    await assertion
    expect(capturedSignal?.aborted).toBe(true)
    expect(onAccessDenied).not.toHaveBeenCalled()

    const local = new AbortController()
    local.abort()
    const callsBefore = fetchMock.mock.calls.length
    await expect(manager.testAds!({ amsNetId: 'local', adsPort: 851 }, local.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(fetchMock.mock.calls.length).toBe(callsBefore)
    expect(onAccessDenied).not.toHaveBeenCalled()
  })

  it('wires planModbus and generateModbusCode to /api/modbus/* with 403 guard and shared abort', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({
      code: 'FORBIDDEN',
      message: '权限不足',
    }, { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)
    const { manager, onAccessDenied } = await openManager()
    const emptyCatalog = { schemaVersion: '1.0' as const, devices: [], tags: [] }

    await expect(manager.planModbus!({ catalog: emptyCatalog, deviceId: 'mb-1' }, new AbortController().signal))
      .rejects.toMatchObject({ status: 403 })
    expect(fetchMock.mock.calls[0][0]).toBe('/api/modbus/plan')
    expect(onAccessDenied).toHaveBeenCalledTimes(1)

    await expect(manager.generateModbusCode!({ catalog: emptyCatalog, deviceId: 'mb-1' }, new AbortController().signal))
      .rejects.toMatchObject({ status: 403 })
    expect(fetchMock.mock.calls[1][0]).toBe('/api/modbus/codegen')
    expect(onAccessDenied).toHaveBeenCalledTimes(2)

    const aborted = new AbortController()
    aborted.abort()
    await expect(manager.planModbus!({ catalog: emptyCatalog, deviceId: 'mb-1' }, aborted.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    await expect(manager.generateModbusCode!({ catalog: emptyCatalog, deviceId: 'mb-1' }, aborted.signal))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(onAccessDenied).toHaveBeenCalledTimes(2)
  })
})
