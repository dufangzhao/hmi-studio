import { afterEach, expect, it, vi } from 'vitest'
import { ScreenConflictError } from '../contracts'
import type { CommandWriteResponse, ScreenJson } from '../contracts'
import { HmiApiError, getAssetUrl, getScreen, getTagRefs, saveScreen, setSimulatorTag, writeCommand } from './apiClient'

const screen: ScreenJson = {
  schemaVersion: '1.0', id: 'screen', title: 'Screen', revision: 2,
  canvas: { width: 100, height: 100, gridSize: 10, backgroundToken: '--hmi-bg-canvas' },
  nodes: [], edges: [],
}

const response = (value: unknown, status = 200, headers?: Record<string, string>) =>
  new Response(JSON.stringify(value), { status, headers })

afterEach(() => vi.unstubAllGlobals())

it('reads and saves a bare screen with the revision in its body and the hash in If-Match', async () => {
  const updated = { ...screen, revision: 3 }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(screen, 200, { ETag: '"hash-2"' }))
    .mockResolvedValueOnce(response(updated, 200, { ETag: '"hash-3"' }))
  vi.stubGlobal('fetch', fetch)
  expect(await getScreen(screen.id)).toEqual({ screen, etag: '"hash-2"' })
  expect(await saveScreen(screen, '"hash-2"', { force: true })).toEqual({ screen: updated, etag: '"hash-3"' })
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/screens/screen?force=true', {
    method: 'PUT', body: JSON.stringify(screen), credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'If-Match': '"hash-2"' },
  })
})

it('surfaces disk revision conflicts and command interlock rejections', async () => {
  const conflict = { code: 'REVISION_CONFLICT', message: 'Changed', currentRevision: 3, currentEtag: 'hash-3' }
  const blocked = { ok: false, result: 'blocked_interlock', requestId: 'audit', code: 'BLOCKED_INTERLOCK' }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(conflict, 409))
    .mockResolvedValueOnce(response(blocked, 409))
  vi.stubGlobal('fetch', fetch)
  await expect(saveScreen(screen, '"hash-2"')).rejects.toBeInstanceOf(ScreenConflictError)
  expect(fetch.mock.calls[0][0]).toBe('/api/screens/screen')
  await expect(writeCommand({ tagId: '3AH.1QF.cmdOpen', value: true, confirmed: true })).resolves.toEqual(blocked)
})

it('returns structured validation and audit errors and throws for other HTTP errors', async () => {
  const rejected = {
    ok: false, result: 'rejected_validation', code: 'INVALID_TAG',
  } satisfies CommandWriteResponse
  const auditError = {
    ok: false, result: 'audit_error', code: 'AUDIT_WRITE_FAILED', requestId: 'audit',
  } satisfies CommandWriteResponse
  const otherError = { ok: false, code: 'UPSTREAM_ERROR' }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response(rejected, 400))
    .mockResolvedValueOnce(response(auditError, 500))
    .mockResolvedValueOnce(response(otherError, 502))
  vi.stubGlobal('fetch', fetch)
  const request = { tagId: 'unknown', value: true, confirmed: true }

  await expect(writeCommand(request)).resolves.toEqual(rejected)
  await expect(writeCommand(request)).resolves.toEqual(auditError)
  await expect(writeCommand(request)).rejects.toMatchObject({
    name: HmiApiError.name, status: 502, detail: otherError,
  })
})

it('encodes dotted tag IDs and asset path segments, and unwraps the simulator response', async () => {
  const value = { id: '3AH.1QF.status', value: true, quality: 'simulated', tsMs: 1 }
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ tagId: value.id, nodeRefs: [], alarmConfigured: false, alarmEnabled: false }))
    .mockResolvedValueOnce(response({ value }))
  vi.stubGlobal('fetch', fetch)
  await getTagRefs('3AH.1QF.status')
  expect(fetch).toHaveBeenCalledWith('/api/tags/3AH.1QF.status/refs', { credentials: 'same-origin' })
  expect(getAssetUrl('assets/a folder/device#.png')).toBe('/api/assets/a%20folder/device%23.png')
  expect(await setSimulatorTag({ tagId: value.id, value: true, quality: 'simulated' })).toEqual(value)
})
