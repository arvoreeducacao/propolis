import { describe, expect, it, vi } from 'vitest'
import {
  MAX_AGENT_FILES,
  MAX_AGENT_TOTAL_BYTES,
  mediaType,
  prepareAttachments,
  slackFileDownloader,
} from './attachments.js'

const SLACK_FILE = 'https://files.slack.com/files-pri/T1-F1/sheet.xlsx'

describe('agent attachments', () => {
  it('names the media type from the declared type or the file extension', () => {
    expect(mediaType({ name: 'a.png', url: SLACK_FILE, mimetype: 'image/png; charset=binary' })).toBe(
      'image/png',
    )
    expect(mediaType({ name: 'b.PDF', url: SLACK_FILE, mimetype: 'application/octet-stream' })).toBe(
      'application/pdf',
    )
    expect(mediaType({ name: 'c.bin', url: SLACK_FILE })).toBe('application/octet-stream')
  })

  it('stops at the total size and at the number of files', async () => {
    const big = new Uint8Array(20 * 1024 * 1024)
    const download = vi.fn(async (_url: string, maxBytes: number) =>
      big.byteLength <= maxBytes ? big : undefined,
    )
    const files = Array.from({ length: MAX_AGENT_FILES + 2 }, (_, index) => ({
      name: `part-${index}.zip`,
      url: `https://files.slack.com/files-pri/T1-F${index}/part-${index}.zip`,
    }))
    const prepared = await prepareAttachments(files, download)
    expect(prepared.parts).toHaveLength(1)
    expect(download.mock.calls[1]?.[1]).toBe(MAX_AGENT_TOTAL_BYTES - big.byteLength)
    expect(prepared.notes.at(-1)).toBe('2 more attachments were not sent; at most 10 go in one message.')
  })

  it('downloads Slack files with the bot token and refuses a sign-in page', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith('sheet.xlsx')
        ? new Response(new Uint8Array([1, 2, 3]), { headers: { 'content-type': 'application/vnd.ms-excel' } })
        : new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } }),
    )
    const download = slackFileDownloader('test-bot-token', fetchImpl as typeof fetch)
    expect(await download(SLACK_FILE, 10)).toEqual(new Uint8Array([1, 2, 3]))
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-bot-token')
    expect(await download('https://files.slack.com/files-pri/T1-F2/shot.png', 10)).toBeUndefined()
    expect(await download(SLACK_FILE, 2)).toBeUndefined()
    expect(await download('https://example.com/sheet.xlsx', 10)).toBeUndefined()
    expect(await slackFileDownloader(undefined, fetchImpl as typeof fetch)(SLACK_FILE, 10)).toBeUndefined()
  })
})
