import { config } from '@/config'
import type {
  SseTaskEventPayload,
  SseTaskUpdatedEvent,
  SseWorkersUpdatedEvent,
} from '@/types/api'

export type SseConnectionState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'fallback'

export interface SseSubscriptionOptions {
  path: string
  onTaskUpdated?: (payload: SseTaskUpdatedEvent) => void
  onTaskEvent?: (payload: SseTaskEventPayload) => void
  onWorkersUpdated?: (payload: SseWorkersUpdatedEvent) => void
  onStateChange?: (state: SseConnectionState) => void
  maxRetries?: number
}

function buildSseUrl(path: string): string {
  const base = config.apiUrl.replace(/\/+$/, '')
  const cleanPath = path.startsWith('/') ? path : `/${path}`
  return `${base}${cleanPath}`
}

/**
 * Fetch-based Server-Sent Events client using Authorization: Bearer header
 * (never passes tokens in URL query strings).
 * Supports ReadableStream event:/data: framing, AbortController cleanup,
 * exponential backoff reconnects, and automatic fallback signal for TanStack Query polling.
 */
export function subscribeSse(options: SseSubscriptionOptions): () => void {
  const maxRetries = options.maxRetries ?? 4
  let closed = false
  let attempt = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let activeController: AbortController | null = null

  const setState = (state: SseConnectionState) => {
    if (!closed) {
      options.onStateChange?.(state)
    }
  }

  const dispatchFrame = (eventName: string, dataLines: string[]) => {
    if (dataLines.length === 0) return
    const raw = dataLines.join('\n').trim()
    if (!raw) return
    try {
      const parsed: unknown = JSON.parse(raw)
      if (eventName === 'task.updated') {
        options.onTaskUpdated?.(parsed as SseTaskUpdatedEvent)
      } else if (eventName === 'task.event') {
        options.onTaskEvent?.(parsed as SseTaskEventPayload)
      } else if (eventName === 'workers.updated') {
        options.onWorkersUpdated?.(parsed as SseWorkersUpdatedEvent)
      }
    } catch {
      // Ignore malformed JSON frames or keepalive payloads
    }
  }

  const scheduleReconnect = () => {
    if (closed) return
    attempt += 1
    if (attempt > maxRetries) {
      setState('fallback')
      return
    }
    setState('reconnecting')
    const delayMs = Math.min(15000, 1000 * Math.pow(2, attempt - 1))
    retryTimer = setTimeout(() => {
      void connect()
    }, delayMs)
  }

  const connect = async () => {
    if (closed) return
    const token = localStorage.getItem('admin_token')
    if (!token) {
      setState('fallback')
      return
    }

    const controller = new AbortController()
    activeController = controller
    setState(attempt === 0 ? 'connecting' : 'reconnecting')

    try {
      const response = await fetch(buildSseUrl(options.path), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
        signal: controller.signal,
      })

      if (!response.ok || !response.body) {
        if (response.status === 401 || response.status === 403 || response.status === 404) {
          setState('fallback')
          return
        }
        scheduleReconnect()
        return
      }

      attempt = 0
      setState('open')

      const reader = response.body.getReader()
      const decoder = new TextDecoder('utf-8')
      let buffer = ''
      let currentEvent = 'message'
      let currentData: string[] = []

      while (!closed) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (line === '') {
            dispatchFrame(currentEvent, currentData)
            currentEvent = 'message'
            currentData = []
            continue
          }
          if (line.startsWith(':')) {
            // Keepalive comment
            continue
          }
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim()
          } else if (line.startsWith('data:')) {
            currentData.push(line.slice(5).trimStart())
          }
        }
      }

      if (currentData.length > 0) {
        dispatchFrame(currentEvent, currentData)
      }

      if (!closed) {
        scheduleReconnect()
      }
    } catch (err) {
      if (closed || (err instanceof DOMException && err.name === 'AbortError')) {
        return
      }
      scheduleReconnect()
    }
  }

  void connect()

  return () => {
    closed = true
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
    }
    activeController?.abort()
  }
}
