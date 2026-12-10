interface WebViewBridge {
  postMessage?: (message: unknown) => void
}

declare global {
  interface Window {
    chrome?: { webview?: WebViewBridge }
  }
}

export type EmbedEvent = 'ready' | 'screenChanged' | 'tagSelected'

/** 可选消息桥：仅当宿主 WebView2 注入了 `window.chrome.webview` 时才推送。 */
export function postToHost(event: EmbedEvent, payload: unknown): void {
  if (typeof window === 'undefined') return
  window.chrome?.webview?.postMessage?.({ source: 'hmi', event, payload })
}

export function hasHostBridge(): boolean {
  return typeof window !== 'undefined' && typeof window.chrome?.webview?.postMessage === 'function'
}
