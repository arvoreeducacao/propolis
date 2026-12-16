import { afterEach, describe, expect, it } from 'vitest'
import type { BoardWrites } from '../domain/types.js'
import { headerNameIssue, MAX_WRITE_BODY_CHARS, writeCallsIssue, writesTargetIssue } from './calls.js'

const writes: BoardWrites = {
  enabled: true,
  name: 'OMS',
  baseUrl: 'http://backend.test:3001',
  pathPrefix: '/api/admin/orders/',
  keyEnv: 'PROPOLIS_WRITES_OMS_KEY',
  keyHeader: 'x-service-key',
  actorEmailHeader: 'x-actor-email',
  forbidden: [
    { method: 'DELETE', path: '/api/admin/orders/orders/:id', reason: 'cancel the order instead' },
    {
      method: 'POST',
      path: '/api/admin/orders/purchases/:id/reconcile-manual',
      reason: 'only for tests',
    },
  ],
}

describe('writeCallsIssue', () => {
  it('accepts calls under the prefix with a JSON body', () => {
    expect(
      writeCallsIssue(writes, [
        { method: 'PUT', path: '/api/admin/orders/purchases/12/items', body: { items: [] } },
        { method: 'DELETE', path: '/api/admin/orders/skus/869' },
        { method: 'POST', path: '/api/admin/orders/orders/343/cancel' },
      ]),
    ).toBeUndefined()
  })

  it('refuses a path outside the prefix or one that walks out of it', () => {
    expect(writeCallsIssue(writes, [{ method: 'POST', path: '/api/admin/users/1' }])).toMatch(/outside/)
    expect(writeCallsIssue(writes, [{ method: 'POST', path: '/api/admin/orders/../users/1' }])).toMatch(
      /walks out/,
    )
    expect(writeCallsIssue(writes, [{ method: 'POST', path: '/api/admin/orders/orders/..' }])).toMatch(
      /walks out/,
    )
    expect(writeCallsIssue(writes, [{ method: 'POST', path: '/api/admin/orders/a?b=1' }])).toMatch(
      /character/,
    )
  })

  it('refuses the forbidden calls, also with another case or a trailing slash', () => {
    expect(writeCallsIssue(writes, [{ method: 'DELETE', path: '/api/admin/orders/orders/343' }])).toMatch(
      /not allowed: cancel the order instead/,
    )
    expect(writeCallsIssue(writes, [{ method: 'DELETE', path: '/api/admin/orders/ORDERS/343' }])).toMatch(
      /not allowed/,
    )
    expect(writeCallsIssue(writes, [{ method: 'DELETE', path: '/api/admin/orders/orders/343/' }])).toMatch(
      /slash/,
    )
    expect(
      writeCallsIssue(writes, [{ method: 'POST', path: '/api/admin/orders/purchases/7/reconcile-manual' }]),
    ).toMatch(/only for tests/)
  })

  it('refuses more than 20 calls, no call and a body over the limit', () => {
    const call = { method: 'POST' as const, path: '/api/admin/orders/skus' }
    expect(
      writeCallsIssue(
        writes,
        Array.from({ length: 21 }, () => call),
      ),
    ).toMatch(/limit is 20/)
    expect(writeCallsIssue(writes, [])).toMatch(/at least one/)
    expect(writeCallsIssue(writes, [{ ...call, body: { text: 'x'.repeat(MAX_WRITE_BODY_CHARS) } }])).toMatch(
      /longer than/,
    )
  })
})

describe('writesTargetIssue', () => {
  afterEach(() => {
    delete process.env.WRITES_ALLOWED_HOSTS
  })

  it('only accepts a host in WRITES_ALLOWED_HOSTS', () => {
    expect(writesTargetIssue('http://backend.test:3001')).toMatch(/not in WRITES_ALLOWED_HOSTS/)
    process.env.WRITES_ALLOWED_HOSTS = 'backend.test'
    expect(writesTargetIssue('http://backend.test:3001')).toBeUndefined()
    expect(writesTargetIssue('https://evil.example.com')).toMatch(/not in WRITES_ALLOWED_HOSTS/)
    expect(writesTargetIssue('http://user:pass@backend.test')).toMatch(/credentials/)
    expect(writesTargetIssue('ftp://backend.test')).toMatch(/http/)
    expect(writesTargetIssue('http://backend.test:3001?')).toMatch(/query/)
    expect(writesTargetIssue('http://backend.test:3001#')).toMatch(/query/)
  })
})

describe('headerNameIssue', () => {
  it('refuses reserved and malformed header names', () => {
    expect(headerNameIssue('x-service-key')).toBeUndefined()
    expect(headerNameIssue('Authorization')).toMatch(/reserved/)
    expect(headerNameIssue('x bad')).toMatch(/header name/)
  })
})
