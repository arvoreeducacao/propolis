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
    const noWait = { waits: [], sleep: async () => undefined }
    const download = slackFileDownloader('test-bot-token', fetchImpl as typeof fetch, noWait)
    expect(await download(SLACK_FILE, 10)).toEqual(new Uint8Array([1, 2, 3]))
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer test-bot-token')
    expect(await download('https://files.slack.com/files-pri/T1-F2/shot.png', 10)).toEqual({
      failure: 'failed',
      detail: 'html page',
    })
    expect(await download(SLACK_FILE, 2)).toEqual({ failure: 'too_large' })
    expect(await download('https://example.com/sheet.xlsx', 10)).toMatchObject({ failure: 'no_access' })
    expect(await slackFileDownloader(undefined, fetchImpl as typeof fetch)(SLACK_FILE, 10)).toMatchObject({
      failure: 'no_access',
    })
  })

  it('names each file that could not be read, with its type, size and reason', async () => {
    const video = {
      name: 'Screen Recording.mp4',
      url: 'https://files.slack.com/files-pri/T1-F9/screen.mp4',
      mimetype: 'video/mp4',
      size: 20_745_063,
    }
    const tooLarge = await prepareAttachments([video], async () => ({ failure: 'too_large' }))
    expect(tooLarge.parts).toEqual([])
    expect(tooLarge.notes).toEqual([
      'Screen Recording.mp4 (video/mp4): it is larger than the 25 MB that can be sent to you. Size: 19.8 MB. Ask for a smaller copy.',
    ])
    const failed = await prepareAttachments([video], async () => ({
      failure: 'failed',
      detail: 'status 404',
    }))
    expect(failed.notes).toEqual([
      'Screen Recording.mp4 (video/mp4): it could not be downloaded from Slack (status 404). Size: 19.8 MB.',
    ])
    const raised = await prepareAttachments([video], async () => {
      throw new Error('boom')
    })
    expect(raised.notes[0]).toContain('it could not be downloaded from Slack (the download raised an error)')
  })

  it('sends a 20 MB video inline as a file part', async () => {
    const data = new Uint8Array(20_745_063)
    const prepared = await prepareAttachments(
      [
        {
          name: 'Screen Recording.mp4',
          url: 'https://files.slack.com/files-pri/T1-F9/screen.mp4',
          mimetype: 'video/mp4',
          size: data.byteLength,
        },
      ],
      async () => data,
    )
    expect(prepared.notes).toEqual([])
    expect(prepared.parts).toHaveLength(1)
    expect(prepared.parts[0]).toMatchObject({ type: 'input_file', filename: 'Screen Recording.mp4' })
  })

  it('tries again while Slack is still processing a new file', async () => {
    const answers = [
      new Response('missing', { status: 404 }),
      new Response('<html>sign in</html>', { headers: { 'content-type': 'text/html' } }),
      new Response(new Uint8Array([7, 8]), { headers: { 'content-type': 'image/png' } }),
    ]
    const fetchImpl = vi.fn(async () => answers.shift() as Response)
    const sleep = vi.fn(async () => undefined)
    const download = slackFileDownloader('test-bot-token', fetchImpl as typeof fetch, {
      waits: [1, 2, 3],
      sleep,
    })
    expect(await download('https://files.slack.com/files-pri/T1-F3/shot.png', 10)).toEqual(
      new Uint8Array([7, 8]),
    )
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(sleep.mock.calls).toEqual([[1], [2]])
  })

  it('gives up after the last try and does not retry a file that is too large', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failing = vi.fn(async () => new Response('missing', { status: 404 }))
    const sleep = vi.fn(async () => undefined)
    const retry = { waits: [1, 2], sleep }
    expect(
      await slackFileDownloader('test-bot-token', failing as typeof fetch, retry)(SLACK_FILE, 10),
    ).toEqual({ failure: 'failed', detail: 'status 404' })
    expect(failing).toHaveBeenCalledTimes(3)
    expect(warn.mock.calls[0]?.[0]).toBe('slack file download failed after 3 attempts: status 404')
    const big = vi.fn(async () => new Response(new Uint8Array(20)))
    expect(await slackFileDownloader('test-bot-token', big as typeof fetch, retry)(SLACK_FILE, 10)).toEqual({
      failure: 'too_large',
    })
    expect(big).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })
})
