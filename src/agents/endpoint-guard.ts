import { lookup } from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { Agent, buildConnector, fetch as undiciFetch } from 'undici'

const BLOCKED_RANGES: [string, number, 'ipv4' | 'ipv6'][] = [
  ['0.0.0.0', 8, 'ipv4'],
  ['10.0.0.0', 8, 'ipv4'],
  ['100.64.0.0', 10, 'ipv4'],
  ['127.0.0.0', 8, 'ipv4'],
  ['169.254.0.0', 16, 'ipv4'],
  ['172.16.0.0', 12, 'ipv4'],
  ['192.0.0.0', 24, 'ipv4'],
  ['192.0.2.0', 24, 'ipv4'],
  ['192.88.99.0', 24, 'ipv4'],
  ['192.168.0.0', 16, 'ipv4'],
  ['198.18.0.0', 15, 'ipv4'],
  ['198.51.100.0', 24, 'ipv4'],
  ['203.0.113.0', 24, 'ipv4'],
  ['224.0.0.0', 4, 'ipv4'],
  ['240.0.0.0', 4, 'ipv4'],
  ['::', 96, 'ipv6'],
  ['64:ff9b::', 96, 'ipv6'],
  ['64:ff9b:1::', 48, 'ipv6'],
  ['100::', 64, 'ipv6'],
  ['2001::', 32, 'ipv6'],
  ['2001:db8::', 32, 'ipv6'],
  ['2002::', 16, 'ipv6'],
  ['fc00::', 7, 'ipv6'],
  ['fe80::', 10, 'ipv6'],
  ['fec0::', 10, 'ipv6'],
  ['ff00::', 8, 'ipv6'],
]

const blocked = new BlockList()
for (const [network, prefix, family] of BLOCKED_RANGES) blocked.addSubnet(network, prefix, family)

export class AgentEndpointError extends Error {
  constructor(reason: string) {
    super(`agent endpoint refused: ${reason}`)
    this.name = 'AgentEndpointError'
  }
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) return true
  return blocked.check(address, family === 6 ? 'ipv6' : 'ipv4')
}

function normalizedHost(hostname: string): string {
  return hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase()
}

export function allowedAgentHosts(): Set<string> {
  return new Set(
    (process.env.AGENT_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((host) => normalizedHost(host.trim()))
      .filter(Boolean),
  )
}

function requiresHttps(): boolean {
  return process.env.NODE_ENV === 'production'
}

function targetIssue(protocol: string, hostname: string): string | undefined {
  const host = normalizedHost(hostname)
  const allowed = allowedAgentHosts()
  if (allowed.size > 0) return allowed.has(host) ? undefined : `${host} is not in AGENT_ALLOWED_HOSTS`
  if (protocol !== 'https:' && requiresHttps()) return 'must use https'
  if (isIP(host) && isPrivateAddress(host)) return `${host} is a private address`
  return undefined
}

export function agentEndpointIssue(endpoint: string): string | undefined {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return 'must be an http(s) URL'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'must be an http(s) URL'
  if (url.username || url.password) return 'must not carry credentials'
  return targetIssue(url.protocol, url.hostname)
}

export function endpointRefusal(error: unknown): string | undefined {
  if (error instanceof AgentEndpointError) return error.message
  if (error instanceof Error && error.cause instanceof AgentEndpointError) return error.cause.message
  return undefined
}

const publicOnlyLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, '')
    const refused =
      addresses.length === 0 ? hostname : addresses.find((entry) => isPrivateAddress(entry.address))?.address
    if (refused)
      return callback(new AgentEndpointError(`${hostname} resolves to private address ${refused}`), '')
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

let dispatcher: Agent | undefined

function agentDispatcher(): Agent {
  if (dispatcher) return dispatcher
  const direct = buildConnector({})
  const publicOnly = buildConnector({ lookup: publicOnlyLookup })
  dispatcher = new Agent({
    connect: (options, callback) => {
      const issue = targetIssue(options.protocol, options.hostname)
      if (issue) return callback(new AgentEndpointError(issue), null)
      const host = normalizedHost(options.hostname)
      if (allowedAgentHosts().has(host) || isIP(host)) return direct(options, callback)
      publicOnly(options, callback)
    },
  })
  return dispatcher
}

export const agentFetch: typeof fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : input.toString()
  const issue = agentEndpointIssue(url)
  if (issue) throw new AgentEndpointError(issue)
  const response = await undiciFetch(url, {
    ...(init as Parameters<typeof undiciFetch>[1]),
    dispatcher: agentDispatcher(),
  })
  return response as unknown as Response
}
