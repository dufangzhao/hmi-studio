import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { IconClose } from './icons'

export type ToastTone = 'info' | 'success' | 'warn' | 'error'
export type Notify = (message: string, tone?: ToastTone, detail?: string) => void

interface ToastItem {
  id: number
  message: string
  tone: ToastTone
  detail?: string
}

const ToastContext = createContext<Notify>(() => {})

export function useToast(): Notify {
  return useContext(ToastContext)
}

const LIFETIME_MS: Record<ToastTone, number> = {
  info: 3000,
  success: 3000,
  warn: 6000,
  error: 6000,
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(0)
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>())

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id)
    if (timer !== undefined) {
      clearTimeout(timer)
      timers.current.delete(id)
    }
    setItems((current) => current.filter((item) => item.id !== id))
  }, [])

  const notify = useCallback<Notify>((message, tone = 'info', detail) => {
    const id = nextId.current++
    setItems((current) => [...current.slice(-3), { id, message, tone, detail }])
    timers.current.set(id, setTimeout(() => dismiss(id), LIFETIME_MS[tone]))
  }, [dismiss])

  useEffect(() => () => {
    timers.current.forEach((timer) => clearTimeout(timer))
    timers.current.clear()
  }, [])

  const value = useMemo(() => notify, [notify])

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="hmi-toasts" role="status" aria-live="polite">
        {items.map((item) => (
          <div key={item.id} className="hmi-toast" data-tone={item.tone}>
            <span className="hmi-toast__mark" aria-hidden="true" />
            <div className="hmi-toast__body">
              <span className="hmi-toast__text">{item.message}</span>
              {item.detail ? <span className="hmi-toast__detail">{item.detail}</span> : null}
            </div>
            <button
              type="button"
              className="hmi-toast__close"
              aria-label="关闭提示"
              onClick={() => dismiss(item.id)}
            >
              <IconClose size={12} />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  )
}
