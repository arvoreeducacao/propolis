import type { BoardWrites, ForbiddenWrite, WriteMethod } from '../domain/types.js'

export const MAX_WRITE_CALLS = 20
export const MAX_WRITE_BODY_CHARS = 20_000
export const MAX_WRITE_LABEL_CHARS = 300
export const WRITE_PROPOSAL_LIFETIME_MS = 24 * 60 * 60 * 1000

export type WriteBody = Record<string, unknown> | unknown[]

export interface WriteCall {
  method: WriteMethod
  path: string
  body?: WriteBody
}

const PATH_SHAPE = /^\/[A-Za-z0-9_\-/.]+$/
const UNSAFE_FRAGMENTS = ['//', '/./', '/../']
const RESERVED_HEADERS = new Set(['authorization', 'cookie', 'host', 'content-type', 'content-length'])

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function forbiddenPattern(path: string): RegExp {
  const segments = path
    .split('/')
    .map((segment) => (segment.startsWith(':') ? '[^/]+' : escapeRegExp(segment)))
  return new RegExp(`^${segments.join('/')}$`, 'i')
}

function pathIssue(path: string, prefix: string): string | undefined {
  if (!path.startsWith(prefix)) return `${path} is outside ${prefix}`
  if (!PATH_SHAPE.test(path)) return `${path} has a character a route never has`
  if (UNSAFE_FRAGMENTS.some((fragment) => path.includes(fragment)) || /\/\.{1,2}$/.test(path))
    return `${path} walks out of the route`
  if (path.endsWith('/')) return `${path} ends with a slash`
  return undefined
}

function forbiddenIssue(call: WriteCall, forbidden: ForbiddenWrite[]): string | undefined {
  const rule = forbidden.find(
    (candidate) => candidate.method === call.method && forbiddenPattern(candidate.path).test(call.path),
  )
  return rule ? `${call.method} ${call.path} is not allowed: ${rule.reason}` : undefined
}

function bodyIssue(call: WriteCall): string | undefined {
  if (call.body === undefined) return undefined
  if (typeof call.body !== 'object' || call.body === null) return `the body of ${call.path} is not JSON`
  if (JSON.stringify(call.body).length > MAX_WRITE_BODY_CHARS)
    return `the body of ${call.path} is longer than ${MAX_WRITE_BODY_CHARS} characters as JSON`
  return undefined
}

export function writeCallsIssue(writes: BoardWrites, calls: readonly WriteCall[]): string | undefined {
  if (calls.length === 0) return 'send at least one call'
  if (calls.length > MAX_WRITE_CALLS)
    return `${calls.length} calls on one card; the limit is ${MAX_WRITE_CALLS}`
  for (const call of calls) {
    const issue =
      pathIssue(call.path, writes.pathPrefix) ??
      forbiddenIssue(call, writes.forbidden ?? []) ??
      bodyIssue(call)
    if (issue) return issue
  }
  return undefined
}

function normalizedHost(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
}

export function allowedWriteHosts(): Set<string> {
  return new Set(
    (process.env.WRITES_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((host) => normalizedHost(host.trim()))
      .filter(Boolean),
  )
}

export function writesTargetIssue(baseUrl: string): string | undefined {
  if (/[?#]/.test(baseUrl)) return 'must not carry a query or a fragment'
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return 'must be an http(s) URL'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'must be an http(s) URL'
  if (url.username || url.password) return 'must not carry credentials'
  if (url.search || url.hash) return 'must not carry a query or a fragment'
  const host = normalizedHost(url.hostname)
  return allowedWriteHosts().has(host) ? undefined : `${host} is not in WRITES_ALLOWED_HOSTS`
}

export function headerNameIssue(name: string): string | undefined {
  if (!/^[A-Za-z0-9-]{1,60}$/.test(name)) return 'must be an HTTP header name'
  return RESERVED_HEADERS.has(name.toLowerCase()) ? `${name} is reserved` : undefined
}
