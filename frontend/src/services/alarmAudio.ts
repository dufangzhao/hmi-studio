import type { AlarmPriority } from '../contracts'

/**
 * 纯离线工业双音阶告警音（Web Audio API 实时合成）。
 *
 * 设计要点：
 * - **零外链**：不加载任何音频文件、字体或 CDN，只用 `OscillatorNode` + `GainNode` 合成。
 * - **双音阶**：ISA-18.2 风格的「高低双音」交替，`critical`/`high` 更急促、音高更高，
 *   `medium`/`low` 更低沉缓慢，让操作员不看屏幕也能凭听觉区分级别。
 * - **自动播放兜底**：浏览器在无用户手势前会把 `AudioContext` 置为 `suspended`；
 *   这里一律 `try/catch` 并静默降级，**绝不抛未捕获异常**、绝不阻塞界面。
 * - **静音开关**：`setMuted()` 立即静音并停止正在播放的音；静音状态持久化到
 *   `localStorage`（这是 UI 偏好，不是凭证，允许落盘）。
 */

const STORAGE_KEY = 'hmi.alarmAudio.muted'
const PRIORITY_RANK: Record<AlarmPriority, number> = { low: 0, medium: 1, high: 2, critical: 3 }

interface ToneStep {
  /** 相对起始时间的偏移（秒）。 */
  at: number
  /** 持续时长（秒）。 */
  duration: number
  /** 频率（Hz）。 */
  frequency: number
  /** 峰值增益（0–1）。 */
  gain: number
}

interface AlarmPattern {
  steps: ToneStep[]
  /** 一轮总时长（秒），用于循环调度。 */
  cycle: number
  /** 最多循环轮数；`undefined` 表示持续直到 `stop()`。 */
  repeat?: number
}

const PATTERNS: Record<'critical' | 'high' | 'medium' | 'low', AlarmPattern> = {
  // 急促三连高音：最紧急，明显区别于其余级别。
  critical: {
    cycle: 1.05,
    steps: [
      { at: 0.00, duration: 0.14, frequency: 1046.5, gain: 0.22 },
      { at: 0.20, duration: 0.14, frequency: 1318.5, gain: 0.22 },
      { at: 0.40, duration: 0.14, frequency: 1568.0, gain: 0.24 },
      { at: 0.62, duration: 0.30, frequency: 784.0, gain: 0.14 },
    ],
  },
  // 经典双音（高低交替）：工业现场最常见的「报警提示」。
  high: {
    cycle: 1.20,
    steps: [
      { at: 0.00, duration: 0.22, frequency: 880.0, gain: 0.20 },
      { at: 0.32, duration: 0.22, frequency: 660.0, gain: 0.20 },
      { at: 0.70, duration: 0.34, frequency: 440.0, gain: 0.12 },
    ],
  },
  // 单次柔和双音：提示级，不制造现场紧张感。
  medium: {
    cycle: 1.60,
    steps: [
      { at: 0.00, duration: 0.24, frequency: 587.3, gain: 0.14 },
      { at: 0.34, duration: 0.30, frequency: 493.9, gain: 0.12 },
    ],
  },
  // 低缓单音：仅记录级，最轻。
  low: {
    cycle: 2.00,
    steps: [{ at: 0.00, duration: 0.42, frequency: 392.0, gain: 0.10 }],
  },
}

/** 单个 `AudioContext` 惰性创建；测试环境（无 Web Audio）下恒为 `undefined`。 */
type AudioContextCtor = new () => AudioContext

function resolveAudioContextCtor(): AudioContextCtor | undefined {
  const scope = globalThis as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor }
  return scope.AudioContext ?? scope.webkitAudioContext
}

function readStoredMute(): boolean {
  try {
    return globalThis.localStorage?.getItem(STORAGE_KEY) === '1'
  } catch {
    // Safari 隐私模式 / 禁用存储：静默忽略，默认不静音。
    return false
  }
}

export class AlarmAudio {
  private context?: AudioContext
  private master?: GainNode
  private activeSources = new Set<OscillatorNode>()
  private repeatTimer?: ReturnType<typeof setTimeout>
  private muted: boolean
  private lastPlayedAtMs = 0
  private lastPriority: AlarmPriority | null = null
  private pendingPriority: AlarmPriority | null = null
  /** 同一报警 8 秒内不重复播放，避免事件抖动造成连续蜂鸣。 */
  private static readonly THROTTLE_MS = 8_000

  constructor(muted = readStoredMute()) {
    this.muted = muted
  }

  get isMuted(): boolean { return this.muted }
  get isUnlocked(): boolean { return this.context?.state === 'running' }

  clearPending(): void {
    this.pendingPriority = null
  }

  /** 将尚未解锁的待播级别与当前真实未确认最高级别对齐（确认最高级后降级，全部确认后清空）。 */
  syncPending(priority: AlarmPriority | null): void {
    if (this.pendingPriority === null) return
    this.pendingPriority = priority
  }

  setMuted(muted: boolean): void {
    if (this.muted === muted) return
    this.muted = muted
    if (muted) {
      this.clearPending()
      this.stop()
    }
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, muted ? '1' : '0')
    } catch {
      /* 存储不可用时静默忽略。 */
    }
  }

  toggleMuted(): boolean {
    this.setMuted(!this.muted)
    return this.muted
  }

  /** 浏览器要求用户手势后才能出声：任何点击/按键都可以调用它解锁。 */
  async unlock(): Promise<void> {
    const context = this.ensureContext()
    if (!context) return
    try {
      if (context.state === 'suspended') await context.resume()
      if (this.context !== context || context.state !== 'running' || this.muted) return
      const priority = this.pendingPriority
      this.clearPending()
      if (priority !== null) this.play(priority)
    } catch {
      /* 仍被策略拦截，保留待播报警供下一次手势解锁。 */
    }
  }

  /**
   * 播放一轮告警音。静音、无 Web Audio 支持、或上下文无法启动时**静默返回 `false`**。
   * 绝不抛异常：调用点通常位于 WS 帧回调里。
   */
  play(priority: AlarmPriority = 'high'): boolean {
    if (this.muted) return false
    const context = this.ensureContext()
    if (!context) return false
    if (context.state === 'suspended') {
      if (this.pendingPriority === null || PRIORITY_RANK[priority] > PRIORITY_RANK[this.pendingPriority]) {
        this.pendingPriority = priority
      }
      return false
    }
    if (context.state !== 'running') return false
    const nowMs = Date.now()
    if (this.lastPriority === priority && nowMs - this.lastPlayedAtMs < AlarmAudio.THROTTLE_MS) return false
    try {
      this.stop()
      this.schedule(context, priority)
      this.lastPlayedAtMs = nowMs
      this.lastPriority = priority
      return true
    } catch {
      this.stop()
      return false
    }
  }

  /** 立即停止正在播放的音并清除循环调度。 */
  stop(): void {
    clearTimeout(this.repeatTimer)
    this.repeatTimer = undefined
    for (const source of this.activeSources) {
      try {
        source.stop()
        source.disconnect()
      } catch {
        /* 已停止的节点再 stop 会抛 InvalidStateError：忽略即可。 */
      }
    }
    this.activeSources.clear()
    // 保持 context 可复用，并断开已停止的音频节点。
    try { this.master?.disconnect() } catch { /* noop */ }
    this.master = undefined
  }

  /** 释放底层音频资源（组件卸载 / 测试收尾）。 */
  dispose(): void {
    this.clearPending()
    this.stop()
    const context = this.context
    this.context = undefined
    if (context && context.state !== 'closed') void context.close().catch(() => {})
  }

  private ensureContext(): AudioContext | undefined {
    if (this.context) return this.context
    const Ctor = resolveAudioContextCtor()
    if (!Ctor) return undefined
    try {
      this.context = new Ctor()
      return this.context
    } catch {
      return undefined
    }
  }

  private schedule(context: AudioContext, priority: AlarmPriority): void {
    const pattern = PATTERNS[priority] ?? PATTERNS.high
    const master = context.createGain()
    master.gain.value = 1
    master.connect(context.destination)
    this.master = master
    this.emitCycle(context, master, pattern)
    // 只响一轮：工业报警靠横幅与徽标持续提示，声音不无限循环打扰现场。
    this.repeatTimer = setTimeout(() => { this.stop() }, pattern.cycle * 1000 + 200)
  }

  private emitCycle(context: AudioContext, master: GainNode, pattern: AlarmPattern): void {
    const start = context.currentTime + 0.02
    for (const step of pattern.steps) {
      const oscillator = context.createOscillator()
      const envelope = context.createGain()
      oscillator.type = 'triangle'
      oscillator.frequency.setValueAtTime(step.frequency, start + step.at)
      // 梯形包络：快速起音 + 平顶 + 短释放，避免爆音。
      envelope.gain.setValueAtTime(0.0001, start + step.at)
      envelope.gain.exponentialRampToValueAtTime(step.gain, start + step.at + 0.02)
      envelope.gain.setValueAtTime(step.gain, start + step.at + Math.max(0.02, step.duration - 0.05))
      envelope.gain.exponentialRampToValueAtTime(0.0001, start + step.at + step.duration)
      oscillator.connect(envelope)
      envelope.connect(master)
      oscillator.start(start + step.at)
      oscillator.stop(start + step.at + step.duration + 0.02)
      this.activeSources.add(oscillator)
      oscillator.onended = () => {
        this.activeSources.delete(oscillator)
        try { oscillator.disconnect() } catch { /* noop */ }
        try { envelope.disconnect() } catch { /* noop */ }
      }
    }
  }
}

export const alarmAudio = new AlarmAudio()
