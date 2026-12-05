import type { RequestEvent } from './types.js'

type Listener = (event: RequestEvent) => void | Promise<void>

const listeners = new Set<Listener>()

export function onRequestEvent(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function emitRequestEvent(event: RequestEvent): void {
  for (const listener of listeners) {
    Promise.resolve()
      .then(() => listener(event))
      .catch((error: unknown) => {
        console.error(`listener failed for ${event.name} on ${event.request.id}`, error)
      })
  }
}

export function clearRequestEventListeners(): void {
  listeners.clear()
}
