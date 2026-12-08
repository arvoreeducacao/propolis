import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { agentEndpointIssue, agentFetch, endpointRefusal, isPrivateAddress } from './endpoint-guard.js'

let server: Server
let port: number
let hits: string[] = []

beforeAll(async () => {
  server = createServer((request, response) => {
    hits.push(`${request.headers.host}${request.url}`)
    if (request.url === '/redirect') {
      response.writeHead(302, { location: `http://127.0.0.1:${port}/landed` })
      response.end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as AddressInfo).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

const nodeEnv = process.env.NODE_ENV

afterEach(() => {
  hits = []
  delete process.env.AGENT_ALLOWED_HOSTS
  if (nodeEnv === undefined) delete process.env.NODE_ENV
  else process.env.NODE_ENV = nodeEnv
})

async function refusalOf(url: string, init?: RequestInit): Promise<string | undefined> {
  try {
    await agentFetch(url, init)
    return undefined
  } catch (error) {
    return endpointRefusal(error)
  }
}

describe('agent endpoint guard', () => {
  it('knows the private, loopback and link-local ranges', () => {
    for (const address of [
      '127.0.0.1',
      '10.244.16.173',
      '172.20.0.10',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '::',
      'fd00:ec2::254',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:a9fe:a9fe',
      '64:ff9b::a9fe:a9fe',
      'not-an-ip',
    ])
      expect(isPrivateAddress(address), address).toBe(true)
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])
      expect(isPrivateAddress(address), address).toBe(false)
  })

  it('refuses endpoints that are not public http(s) addresses', () => {
    expect(agentEndpointIssue('https://agents.example.com/v1')).toBeUndefined()
    expect(agentEndpointIssue('not a url')).toBe('must be an http(s) URL')
    expect(agentEndpointIssue('file:///etc/passwd')).toBe('must be an http(s) URL')
    expect(agentEndpointIssue('https://user:pass@agents.example.com')).toBe('must not carry credentials')
    expect(agentEndpointIssue('http://169.254.169.254/latest/meta-data')).toMatch(/private address/)
    expect(agentEndpointIssue('http://2130706433/')).toMatch(/private address/)
    expect(agentEndpointIssue('http://[::ffff:127.0.0.1]/')).toMatch(/private address/)
    expect(agentEndpointIssue('http://agents.example.com/v1')).toBeUndefined()
    process.env.NODE_ENV = 'production'
    expect(agentEndpointIssue('http://agents.example.com/v1')).toBe('must use https')
  })

  it('takes only the listed hosts when AGENT_ALLOWED_HOSTS is set, even on http and private addresses', () => {
    process.env.NODE_ENV = 'production'
    process.env.AGENT_ALLOWED_HOSTS = 'gateway.agents.svc.cluster.local, Agents.Example.com'
    expect(agentEndpointIssue('http://gateway.agents.svc.cluster.local/v1')).toBeUndefined()
    expect(agentEndpointIssue('https://agents.example.com/v1')).toBeUndefined()
    expect(agentEndpointIssue('https://attacker.example.net/v1')).toBe(
      'attacker.example.net is not in AGENT_ALLOWED_HOSTS',
    )
  })

  it('never connects to a private address literal', async () => {
    expect(await refusalOf(`http://127.0.0.1:${port}/hook`)).toMatch(/private address/)
    expect(hits).toEqual([])
  })

  it('resolves the host before connecting and refuses a private answer', async () => {
    expect(await refusalOf(`http://localhost:${port}/hook`, { method: 'POST', body: '{}' })).toMatch(
      /localhost resolves to private address/,
    )
    expect(hits).toEqual([])
  })

  it('connects to a host the operator allowed', async () => {
    process.env.AGENT_ALLOWED_HOSTS = 'localhost'
    const response = await agentFetch(`http://localhost:${port}/hook`, { method: 'POST', body: '{}' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(hits).toEqual([`localhost:${port}/hook`])
  })

  it('checks every connection a redirect opens', async () => {
    process.env.AGENT_ALLOWED_HOSTS = 'localhost'
    expect(await refusalOf(`http://localhost:${port}/redirect`)).toMatch(
      /127\.0\.0\.1 is not in AGENT_ALLOWED_HOSTS/,
    )
    expect(hits).toEqual([`localhost:${port}/redirect`])
  })
})
