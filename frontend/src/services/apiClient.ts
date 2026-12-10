import { ScreenConflictError } from '../contracts'
import type {
  CommandWriteRequest, CommandWriteResponse, DiagnosticsReport, ProjectResponse, ScreenConflict,
  ScreenJson, ScreenVersion, SimulatorSetRequest, TagRefsResponse, TagRuntimeValue, TagsResponse, WidgetBundle,
} from '../contracts'

export class HmiApiError extends Error {
  constructor(readonly status: number, readonly detail: unknown) {
    super(`HMI API 请求失败（${status}）`)
    this.name = 'HmiApiError'
  }
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw new HmiApiError(response.status, await response.json().catch(() => undefined))
  }
  return response.json() as Promise<T>
}

function jsonBody(method: 'POST' | 'PUT', body: unknown, headers?: Record<string, string>): RequestInit {
  return {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }
}

function screenUrl(screenId: string): string {
  return `/api/screens/${encodeURIComponent(screenId)}`
}

export async function getProject(): Promise<ProjectResponse> {
  return json(await fetch('/api/project'))
}

export async function getWidgets(): Promise<WidgetBundle> {
  return json(await fetch('/api/widgets'))
}

export async function getTags(group?: string): Promise<TagsResponse> {
  const query = group === undefined ? '' : `?group=${encodeURIComponent(group)}`
  return json(await fetch(`/api/tags${query}`))
}

export async function getTagRefs(tagId: string): Promise<TagRefsResponse> {
  return json(await fetch(`/api/tags/${encodeURIComponent(tagId)}/refs`))
}

async function readScreenVersion(response: Response): Promise<ScreenVersion> {
  const screen = await json<ScreenJson>(response)
  const etag = response.headers.get('ETag')
  if (!etag) throw new Error('画面响应缺少 ETag。')
  return { screen, etag }
}

export async function getScreen(screenId: string): Promise<ScreenVersion> {
  return readScreenVersion(await fetch(screenUrl(screenId), { cache: 'no-cache' }))
}

export async function saveScreen(
  screen: ScreenJson,
  etag: string,
  options: { force?: boolean; expectedRevision?: number } = {},
): Promise<ScreenVersion> {
  const { force = false, expectedRevision = screen.revision } = options
  const response = await fetch(
    `${screenUrl(screen.id)}${force ? '?force=true' : ''}`,
    jsonBody('PUT', { ...screen, revision: expectedRevision }, { 'If-Match': etag }),
  )
  if (response.status === 409) {
    const conflict: ScreenConflict = await response.json()
    throw new ScreenConflictError(conflict)
  }
  return readScreenVersion(response)
}

export async function getDiagnostics(): Promise<DiagnosticsReport> {
  return json(await fetch('/api/diagnostics'))
}

export async function writeCommand(request: CommandWriteRequest): Promise<CommandWriteResponse> {
  const response = await fetch('/api/commands/write', jsonBody('POST', request))
  if (response.ok) return json(response)
  const detail = await response.json().catch(() => undefined)
  if (detail?.ok === false && (detail.requestId === undefined || typeof detail.requestId === 'string')) {
    switch (detail.result) {
      case 'blocked_interlock':
      case 'rejected_validation':
      case 'rejected_stale_binding':
      case 'driver_error':
      case 'audit_error':
        return detail
    }
  }
  throw new HmiApiError(response.status, detail)
}

export async function setSimulatorTag(request: SimulatorSetRequest): Promise<TagRuntimeValue> {
  const result = await json<{ value: TagRuntimeValue }>(await fetch('/api/simulator/set', jsonBody('POST', request)))
  return result.value
}

export function getAssetUrl(path: string): string {
  const segments = path.replace(/^assets\//, '').split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..' || segment.includes('\\'))) {
    throw new TypeError('设备图路径须相对于工程 assets 目录。')
  }
  return `/api/assets/${segments.map(encodeURIComponent).join('/')}`
}

export const apiClient = {
  getProject, getWidgets, getTags, getTagRefs, getScreen, saveScreen, getDiagnostics,
  writeCommand, setSimulatorTag, getAssetUrl,
}
