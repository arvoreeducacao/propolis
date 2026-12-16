import type { BoardWrites } from '../domain/types.js'
import { readSecretEnv } from '../secret-env.js'
import { type WriteCall, writeCallsIssue, writesTargetIssue } from './calls.js'
import type { WriteOutcome } from './proposals.js'

const CALL_TIMEOUT_MS = 60_000
const MAX_MESSAGE_CHARS = 400

export function writesUnavailable(writes: BoardWrites | undefined): string | undefined {
  if (!writes?.enabled) return 'writes are off on this board'
  if (!readSecretEnv('writes', writes.keyEnv)) return `${writes.keyEnv} is not set`
  return writesTargetIssue(writes.baseUrl)
}

function messageOf(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object') {
    const message = (payload as { message?: unknown }).message
    if (typeof message === 'string') return message
    if (Array.isArray(message)) return message.filter((item) => typeof item === 'string').join('; ')
  }
  if (typeof payload === 'string' && payload.trim()) return payload
  return payload === undefined ? fallback : JSON.stringify(payload)
}

function cut(text: string): string {
  return text.length > MAX_MESSAGE_CHARS ? text.slice(0, MAX_MESSAGE_CHARS) : text
}

async function send(
  writes: BoardWrites,
  key: string,
  call: WriteCall,
  actorEmail: string,
  fetchImpl: typeof fetch,
): Promise<WriteOutcome> {
  const body = call.body === undefined ? undefined : JSON.stringify(call.body)
  try {
    const response = await fetchImpl(`${writes.baseUrl.replace(/\/+$/, '')}${call.path}`, {
      method: call.method,
      headers: {
        [writes.keyHeader]: key,
        [writes.actorEmailHeader]: actorEmail,
        'user-agent': 'propolis',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    })
    const text = await response.text().catch(() => '')
    let payload: unknown = text || undefined
    try {
      payload = text ? JSON.parse(text) : undefined
    } catch {
      payload = text
    }
    return {
      ok: response.ok,
      status: response.status,
      message: cut(messageOf(payload, response.ok ? 'ok' : response.statusText || `HTTP ${response.status}`)),
    }
  } catch (error) {
    return { ok: false, status: 0, message: cut(error instanceof Error ? error.message : String(error)) }
  }
}

export async function runWriteCalls(input: {
  writes: BoardWrites
  calls: readonly WriteCall[]
  actorEmail: string
  fetchImpl?: typeof fetch
  onOutcome?: (outcomes: WriteOutcome[]) => void
}): Promise<WriteOutcome[]> {
  const refusal = writesUnavailable(input.writes) ?? writeCallsIssue(input.writes, input.calls)
  if (refusal) return [{ ok: false, status: 0, message: refusal }]
  const key = readSecretEnv('writes', input.writes.keyEnv) as string
  const outcomes: WriteOutcome[] = []
  for (const call of input.calls) {
    const outcome = await send(input.writes, key, call, input.actorEmail, input.fetchImpl ?? fetch)
    outcomes.push(outcome)
    input.onOutcome?.([...outcomes])
    if (!outcome.ok) break
  }
  return outcomes
}
