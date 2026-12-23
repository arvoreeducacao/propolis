import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deliverPhoneNotice, type PhoneNotice } from './phone.js'

const NOTICE: PhoneNotice = {
  id: 'REQ-1-answered-7',
  to: ['rita@example.com'],
  title: 'Request REQ-1 has an answer',
  body: 'Open it to read the answer.',
  url: 'https://board.example.com/r/REQ-1',
}

describe('phone notice delivery', () => {
  let folder: string
  let service: { url: string; tokenFile: string }

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'phone-'))
    service = { url: 'http://phones.internal:3001/v1/notices', tokenFile: join(folder, 'token') }
    writeFileSync(service.tokenFile, 'first\n')
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    rmSync(folder, { recursive: true })
    vi.restoreAllMocks()
  })

  const answering = (...statuses: number[]) =>
    vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: statuses.shift() ?? 202 }))

  it('sends the notice with the token of the file, read again on each try', async () => {
    const fetchImpl = answering(503)
    fetchImpl.mockImplementationOnce(async () => {
      writeFileSync(service.tokenFile, 'second\n')
      return new Response(null, { status: 503 })
    })
    await deliverPhoneNotice(service, NOTICE, fetchImpl as unknown as typeof fetch, [0])
    const tokens = fetchImpl.mock.calls.map(
      ([, init]) => (init.headers as Record<string, string>).authorization,
    )
    expect(tokens).toEqual(['Bearer first', 'Bearer second'])
    expect(JSON.parse(String(fetchImpl.mock.calls[0]?.[1].body))).toEqual(NOTICE)
  })

  it('does not insist when the service refuses the notice', async () => {
    const fetchImpl = answering(403)
    await deliverPhoneNotice(service, NOTICE, fetchImpl as unknown as typeof fetch, [0, 0])
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('gives up quietly when the service is out or the token is missing', async () => {
    const down = vi.fn(async () => {
      throw new TypeError('fetch failed')
    })
    await deliverPhoneNotice(service, NOTICE, down as unknown as typeof fetch, [0, 0])
    expect(down).toHaveBeenCalledTimes(3)
    const never = answering()
    await deliverPhoneNotice(
      { ...service, tokenFile: join(folder, 'gone') },
      NOTICE,
      never as unknown as typeof fetch,
      [],
    )
    expect(never).not.toHaveBeenCalled()
  })
})
