import { useLayoutEffect, useState } from 'react'
import { sameEtag } from '../app/screenSync'
import type { DataSourceMode, DeviceStatusResponse } from '../contracts'
import { HmiApiError } from '../services/apiClient'
import { useConnectionStatus } from '../services/realtimeStore'
import { wsClient } from '../services/wsClient'

const REFRESH_MS = 2_000
const TIMEOUT_MS = 4_000

export interface DeviceStatusSource {
  signal: AbortSignal
  mode: DataSourceMode
  etag: string
  observedEtag: string | null
  paused: boolean
  read: (signal: AbortSignal) => Promise<DeviceStatusResponse>
}

interface Snapshot {
  data?: DeviceStatusResponse
  message?: string
}

export function useDeviceStatus(
  { signal, mode, etag, observedEtag, paused, read }: DeviceStatusSource,
): Snapshot & { connected: boolean } {
  const connection = useConnectionStatus()
  const [snapshot, setSnapshot] = useState<Snapshot>({})
  const outOfDate = observedEtag !== null && !sameEtag(observedEtag, etag)

  useLayoutEffect(() => {
    setSnapshot({})
    if (paused || outOfDate || connection !== 'connected' || signal.aborted) return

    let nextRead: ReturnType<typeof setTimeout> | undefined
    let active: AbortController | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined

    const stop = () => {
      clearTimeout(nextRead)
      clearTimeout(deadline)
      active?.abort()
      active = undefined
    }

    async function refresh() {
      const controller = new AbortController()
      active = controller
      let timedOut = false
      let retry = true
      deadline = setTimeout(() => {
        timedOut = true
        controller.abort()
        setSnapshot({ message: '等待上位机返回数据源状态超时。' })
      }, TIMEOUT_MS)

      try {
        const data = await read(controller.signal)
        if (active !== controller || controller.signal.aborted || signal.aborted) return
        if (typeof data?.tagsEtag !== 'string' || !Array.isArray(data.devices)) {
          setSnapshot({ message: '上位机返回的数据源状态不可用。请检查上位机服务。' })
        } else if (!sameEtag(data.tagsEtag, etag)) {
          setSnapshot({ message: '数据源状态对应另一版点表。请重新加载点表后查看。' })
        } else if (data.mode !== mode) {
          setSnapshot({ message: '数据源状态与当前工程的运行方式不一致。' })
        } else {
          setSnapshot({ data })
        }
      } catch (cause) {
        if (active !== controller || timedOut || signal.aborted) return
        if (cause instanceof HmiApiError && cause.isAuthFailure) {
          retry = false
          setSnapshot({ message: '当前会话无法查看数据源状态。' })
        } else if (cause instanceof HmiApiError && cause.status === 404) {
          retry = false
          setSnapshot({ message: '当前上位机服务未提供数据源状态。' })
        } else {
          setSnapshot({ message: '暂时无法读取数据源状态。' })
        }
      } finally {
        if (active === controller) {
          clearTimeout(deadline)
          active = undefined
          if (retry && !signal.aborted) nextRead = setTimeout(() => { void refresh() }, REFRESH_MS)
        }
      }
    }

    const restart = () => {
      stop()
      setSnapshot({})
      if (!signal.aborted && document.visibilityState !== 'hidden') void refresh()
    }
    const abort = () => {
      stop()
      setSnapshot({})
    }
    const unsubscribe = wsClient.onFrame((frame) => {
      if (frame.type === 'project_reloaded' && frame.payload.scope !== 'screen') restart()
    })
    document.addEventListener('visibilitychange', restart)
    signal.addEventListener('abort', abort, { once: true })
    restart()
    return () => {
      stop()
      unsubscribe()
      document.removeEventListener('visibilitychange', restart)
      signal.removeEventListener('abort', abort)
    }
  }, [connection, etag, mode, outOfDate, paused, read, signal])

  const connected = connection === 'connected'
  if (!connected) return { connected, message: '上位机服务连接中断，暂时无法查看数据源状态。' }
  if (outOfDate) return { connected, message: '点表已更新。请重新加载点表后查看数据源状态。' }
  if (paused || signal.aborted) return { connected }
  return { connected, ...snapshot }
}
