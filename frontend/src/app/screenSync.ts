import type { ProjectReloaded, ScreenVersion } from '../contracts'

type ScreenReload = Extract<ProjectReloaded, { scope: 'screen' }>
type ScreenLoad = { screenId: string; hint?: ScreenReload; recheck?: boolean }
export type ReloadHint = Pick<ScreenReload, 'revision' | 'etag'>

export interface ScreenBaseline extends ScreenVersion {
  revision: number
  retainedDraft: boolean
}

export function normalizeEtag(etag: string): string {
  return etag.trim().replace(/^W\/\s*/i, '').replace(/^"(.*)"$/, '$1').toLowerCase()
}

export function sameEtag(a: string, b: string): boolean {
  return normalizeEtag(a) === normalizeEtag(b)
}

interface ScreenSyncOptions {
  getScreen: (screenId: string) => Promise<ScreenVersion>
  readEdits: () => { editSeq: number; dirty: boolean }
  setBaseline: (baseline: ScreenBaseline, replaceDraft: boolean) => void
  setPendingReload: (hint: ReloadHint | null) => void
  onAutoSync: () => void
  setReconnectUnverified: (unverified: boolean) => void
  setReloadingScreen?: (reloading: boolean) => void
}

export function createScreenSync(options: ScreenSyncOptions) {
  let epoch = 0
  let baseline: ScreenBaseline | undefined
  let automatic: { hint?: ScreenReload } | undefined
  let inFlightSave: { startSeq: number; epoch: number } | undefined
  let loading: ScreenLoad | undefined
  let reconnectUnverified = false
  let deferredReloads: ScreenReload[] = []
  let reloading = false

  function setReconnectUnverified(unverified: boolean) {
    reconnectUnverified = unverified
    options.setReconnectUnverified(unverified)
  }

  function isActiveUpdate(payload: ScreenReload) {
    return payload.screenId === baseline?.screen.id && !sameEtag(payload.etag, baseline.etag)
  }

  // 从收到新版通知到读取结束都禁止操作。切屏或保存只会推迟读取，不能提前解除保护。
  function updateReloading() {
    const next = !!automatic || (!!loading?.hint && isActiveUpdate(loading.hint)) || deferredReloads.some(isActiveUpdate)
    if (next === reloading) return
    reloading = next
    options.setReloadingScreen?.(next)
  }

  function adoptScreen(version: ScreenVersion) {
    automatic = undefined
    baseline = { ...version, revision: version.screen.revision, retainedDraft: false }
    options.setBaseline(baseline, true)
    options.setPendingReload(null)
    updateReloading()
  }

  function deferReload(payload: ScreenReload) {
    // 只暂存当前画面的通知。最后一条若是自己的保存回声，只需再保留最近一条不同的版本。
    const other = deferredReloads.find((item) => !sameEtag(payload.etag, item.etag))
    deferredReloads = other ? [payload, other] : [payload]
  }

  async function refreshActiveScreen(hint?: ScreenReload) {
    // While moving from A to B, a notification for B can beat the first GET.
    // Hold it against the pending read, before filtering for the still-active A.
    if (loading && hint?.screenId === loading.screenId && typeof hint.etag === 'string') {
      loading.hint = hint
      updateReloading()
      return
    }
    if (!baseline) return
    const screenId = baseline.screen.id
    if (hint && (hint.screenId !== screenId || typeof hint.etag !== 'string')) return
    if (inFlightSave || loading) {
      if (hint) deferReload(hint)
      updateReloading()
      return
    }
    const matchesBaseline = hint !== undefined && sameEtag(hint.etag, baseline.etag)
    // A frame matching the baseline can still supersede an older in-flight GET.
    if (matchesBaseline && !automatic) return

    const start = options.readEdits()
    const keepDraft = start.dirty || baseline.retainedDraft
    if (hint && !matchesBaseline && keepDraft && !reconnectUnverified) {
      automatic = undefined
      options.setPendingReload({ revision: hint.revision, etag: hint.etag })
      updateReloading()
      return
    }

    const request = { hint }
    automatic = request
    updateReloading()
    try {
      const version = await options.getScreen(screenId)
      if (automatic !== request || baseline?.screen.id !== screenId) return
      if (version.screen.id !== screenId) throw new Error('画面响应与当前画面不匹配。')
      if (sameEtag(version.etag, baseline.etag)) {
        if (reconnectUnverified) setReconnectUnverified(false)
        return
      }
      const live = options.readEdits()
      if (keepDraft || live.dirty || live.editSeq !== start.editSeq) {
        options.setPendingReload({ revision: version.screen.revision, etag: version.etag })
        return
      }
      adoptScreen(version)
      if (reconnectUnverified) setReconnectUnverified(false)
      options.onAutoSync()
    } catch {
      if (automatic === request && hint && !matchesBaseline) {
        options.setPendingReload({ revision: hint.revision, etag: hint.etag })
      }
    } finally {
      if (automatic === request) {
        automatic = undefined
        updateReloading()
      }
    }
  }

  function pauseAutoReload() {
    if (automatic?.hint) deferReload(automatic.hint)
    automatic = undefined
    updateReloading()
  }

  function flushDeferredReloads() {
    const pending = deferredReloads.find(isActiveUpdate)
    deferredReloads = []
    if (pending || reconnectUnverified) void refreshActiveScreen(pending)
    else updateReloading()
  }

  function cancelAutoReloads() {
    automatic = undefined
    loading = undefined
    reconnectUnverified = false
    deferredReloads = []
    updateReloading()
  }

  return {
    adoptScreen(version: ScreenVersion) {
      adoptScreen(version)
      setReconnectUnverified(false)
    },
    onReload: (payload: ScreenReload) => refreshActiveScreen(payload),
    onReconnect() {
      // The Faceplate must stay read-only until its active binding is verified.
      setReconnectUnverified(true)
      if (loading) loading.recheck = true
      return refreshActiveScreen()
    },
    cancelAutoReloads,
    /** 取消在途的读取/保存/自动重载，保持或替换会话时防止旧请求覆盖新会话状态。 */
    cancelInFlightOperations() {
      epoch += 1
      inFlightSave = undefined
      cancelAutoReloads()
    },
    /** 彻底重置会话基线与所有在途操作（切号、过期、降权、退出登录清退时调用）。 */
    resetSession() {
      epoch += 1
      baseline = undefined
      inFlightSave = undefined
      cancelAutoReloads()
    },
    /** 仅中止在途切屏读取，不影响正在进行的保存与当前基线；随后立即处理当前画面待决的外部更新与重连核验。 */
    cancelLoading() {
      if (!loading) return
      loading = undefined
      flushDeferredReloads()
    },
    activeScreenId: () => baseline?.screen.id,
    loadingScreenId: () => loading?.screenId ?? null,
    isBusy: () => Boolean(inFlightSave || loading),
    async loadScreen(screenId: string, guardEditSeq?: number, shouldContinue?: () => boolean) {
      if (inFlightSave || loading) return false
      pauseAutoReload()
      const startedEpoch = epoch
      const request: ScreenLoad = { screenId }
      loading = request
      try {
        // Bound retries if edits keep arriving. Never install a known stale target even briefly.
        for (let attempt = 0; attempt < 3; attempt++) {
          request.recheck = false
          const version = await options.getScreen(screenId)
          if (epoch !== startedEpoch || loading !== request || version.screen.id !== screenId) return false
          if (shouldContinue && !shouldContinue()) return false
          // 切屏在途期间产生新编辑时中止切屏并保留原草稿。
          if (guardEditSeq !== undefined && options.readEdits().editSeq !== guardEditSeq) return false
          const hint = request.hint
          if (request.recheck || (hint && !sameEtag(hint.etag, version.etag) && version.screen.revision <= hint.revision))
            continue
          adoptScreen(version)
          return true
        }
        return false
      } catch {
        return false
      } finally {
        if (epoch === startedEpoch && loading === request) {
          loading = undefined
          if (request.hint && baseline?.screen.id === screenId && !sameEtag(request.hint.etag, baseline.etag) &&
              request.hint.revision >= baseline.revision) options.setPendingReload(request.hint)
          flushDeferredReloads()
        }
      }
    },
    beginSave(saveStartSeq: number) {
      if (!baseline || inFlightSave || loading) return undefined
      pauseAutoReload()
      inFlightSave = { startSeq: saveStartSeq, epoch }
      return { etag: baseline.etag, revision: baseline.revision }
    },
    currentSaveToken(): object | undefined {
      return inFlightSave
    },
    isSaveActive(token: object | undefined) {
      return token !== undefined && inFlightSave === token
    },
    endSave(version?: ScreenVersion, token?: object) {
      if (!inFlightSave || !baseline) return false
      if (token !== undefined && inFlightSave !== token) return false
      const keepDraft = !!version && options.readEdits().editSeq !== inFlightSave.startSeq
      inFlightSave = undefined
      if (version && keepDraft) {
        baseline = { ...baseline, etag: version.etag, revision: version.screen.revision, retainedDraft: true }
        options.setBaseline(baseline, false)
        options.setPendingReload(null)
      } else if (version) {
        adoptScreen(version)
      }
      flushDeferredReloads()
      return keepDraft
    },
  }
}
