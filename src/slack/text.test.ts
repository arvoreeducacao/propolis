import { describe, expect, it } from 'vitest'
import {
  blockImages,
  blocksText,
  convertMentions,
  escapeSlackText,
  extractMentionIds,
  ignoreReason,
  isAcceptedBotPost,
  isAppReply,
  isThreadReply,
  slackMrkdwn,
  slackToPlain,
  titleFromText,
  voiceFor,
} from './text.js'

describe('titleFromText', () => {
  it('uses the first non-empty line', () => {
    expect(titleFromText('\n  Login fails  \nmore details', 'Untitled')).toBe('Login fails')
  })

  it('drops the bold markers around a heading line', () => {
    expect(titleFromText('*Export fails*\n\n*Name*\nAna', 'Untitled')).toBe('Export fails')
    expect(titleFromText('*urgent* export fails', 'Untitled')).toBe('*urgent* export fails')
  })

  it('falls back when the text is empty', () => {
    expect(titleFromText('   \n ', 'Untitled')).toBe('Untitled')
  })

  it('cuts long lines at a word boundary with an ellipsis', () => {
    const title = titleFromText(`${'word '.repeat(40)}end`, 'Untitled')
    expect(Array.from(title).length).toBeLessThanOrEqual(80)
    expect(title.endsWith('…')).toBe(true)
    expect(title).not.toContain('wor…')
  })
})

describe('mentions', () => {
  const people = [
    { name: 'Ana Souza', slackUserId: 'U0000000001' },
    { name: 'Ana Souza Lima', slackUserId: 'U0000000002' },
    { name: 'Bruno', slackUserId: 'U0000000003' },
    { name: 'No Slack' },
  ]

  it('converts full names, preferring the longest match', () => {
    expect(convertMentions('ping @Ana Souza Lima and @Ana Souza', people)).toBe(
      'ping <@U0000000002> and <@U0000000001>',
    )
  })

  it('converts a unique first name and ignores partial words', () => {
    expect(convertMentions('@Bruno please, @Brunoo no', people)).toBe('<@U0000000003> please, @Brunoo no')
  })

  it('does not convert an ambiguous first name or people without a Slack id', () => {
    expect(convertMentions('@Ana and @No Slack', people)).toBe('@Ana and @No Slack')
  })

  it('ignores mentions glued to other text such as emails', () => {
    expect(convertMentions('mail me at x@Bruno.com', people)).toBe('mail me at x@Bruno.com')
  })

  it('converts the real name of a person known by a Slack display name', () => {
    const known = [{ name: 'Rocha', slackUserId: 'U0000000004', otherNames: ['Davi Rocha'] }]
    expect(convertMentions('@Davi Rocha and @Rocha, also @Davi', known)).toBe(
      '<@U0000000004> and <@U0000000004>, also <@U0000000004>',
    )
  })

  it('matches a display name whatever the accent encoding', () => {
    const known = [{ name: 'Ze\u0301', slackUserId: 'U0000000005' }]
    expect(convertMentions('oi @Z\u00e9 (Jos\u00e9)', known)).toBe('oi <@U0000000005> (Jos\u00e9)')
  })

  it('converts full names from the Slack directory, but not their first names', () => {
    const directory = [{ name: 'Carla', slackUserId: 'U0000000006', otherNames: ['Carla Dias'] }]
    expect(convertMentions('@Carla Dias and @Carla', [], directory)).toBe('<@U0000000006> and <@U0000000006>')
    expect(convertMentions('@Bia', [], [{ name: 'Bia Lopes', slackUserId: 'U0000000007' }])).toBe('@Bia')
  })

  it('drops a name that two people share', () => {
    const directory = [
      { name: 'Rafa', slackUserId: 'U0000000008' },
      { name: 'Rafa', slackUserId: 'U0000000009' },
    ]
    expect(convertMentions('@Rafa', [], directory)).toBe('@Rafa')
  })

  it('prefers the person already on the board over a namesake from the Slack directory', () => {
    const known = [{ name: 'Rafa', slackUserId: 'U0000000008' }]
    const directory = [{ name: 'Rafa', slackUserId: 'U0000000009' }]
    expect(convertMentions('@Rafa', known, directory)).toBe('<@U0000000008>')
  })

  it("keeps a full name ahead of somebody else's first name", () => {
    const known = [
      { name: 'Bruno', slackUserId: 'U0000000003' },
      { name: 'Bruno Costa', slackUserId: 'U0000000010' },
    ]
    expect(convertMentions('@Bruno', known)).toBe('<@U0000000003>')
  })

  it('extracts mention ids', () => {
    expect(extractMentionIds('hi <@U0000000001> and <@U0000000002|ana> <@U0000000001>')).toEqual([
      'U0000000001',
      'U0000000002',
    ])
  })

  it('escapes Slack control characters', () => {
    expect(escapeSlackText('a < b & c > d')).toBe('a &lt; b &amp; c &gt; d')
  })
})

describe('slackToPlain', () => {
  it('turns Slack markup into readable text', () => {
    const names = new Map([['U0000000001', 'Ana']])
    expect(
      slackToPlain(
        '<@U0000000001> see <https://example.slack.com/x|the doc> and <https://example.com> in <#C0000000001|general> &amp; <!here>',
        names,
      ),
    ).toBe('@Ana see the doc (https://example.slack.com/x) and https://example.com in #general & @here')
  })
})

describe('voiceFor', () => {
  it('marks the requester and everyone else as team', () => {
    expect(voiceFor('slack:U1', { requesterId: 'slack:U1' })).toBe('requester')
    expect(voiceFor('slack:U2', { requesterId: 'slack:U1' })).toBe('team')
  })
})

describe('ignore rules', () => {
  const base = { ts: '1.1', channel: 'C0000000001', user: 'U0000000001', text: 'hello' }

  it('accepts plain messages and file shares', () => {
    expect(ignoreReason(base, 'U0000000009')).toBeUndefined()
    expect(ignoreReason({ ...base, subtype: 'file_share' }, 'U0000000009')).toBeUndefined()
    expect(ignoreReason({ ...base, text: '', files: [{ name: 'a.png' }] }, undefined)).toBeUndefined()
  })

  it('accepts a thread reply that is also sent to the channel', () => {
    const reply = { ...base, ts: '1.2', thread_ts: '1.1', subtype: 'thread_broadcast' }
    expect(ignoreReason(reply, 'U0000000009')).toBeUndefined()
    expect(ignoreReason({ ...reply, thread_ts: undefined }, 'U0000000009')).toBe('subtype')
  })

  it('ignores bots, our own user, other subtypes and empty messages', () => {
    expect(ignoreReason({ ...base, bot_id: 'B1' }, undefined)).toBe('bot')
    expect(ignoreReason({ ...base, user: 'U0000000009' }, 'U0000000009')).toBe('self')
    expect(ignoreReason({ ...base, subtype: 'message_changed' }, undefined)).toBe('subtype')
    expect(ignoreReason({ ...base, user: undefined }, undefined)).toBe('no_user')
    expect(ignoreReason({ ...base, text: '  ' }, undefined)).toBe('empty')
  })

  it('accepts a bot only when asked, including the bot_message subtype', () => {
    const bot = { ...base, user: 'U0000000005', bot_id: 'B0000000005' }
    expect(ignoreReason(bot, 'U0000000009')).toBe('bot')
    expect(ignoreReason(bot, 'U0000000009', { acceptBot: true })).toBeUndefined()
    expect(ignoreReason({ ...bot, subtype: 'bot_message' }, undefined, { acceptBot: true })).toBeUndefined()
    expect(ignoreReason({ ...base, subtype: 'bot_message' }, undefined)).toBe('subtype')
    expect(ignoreReason({ ...bot, text: '', blocks: [] }, undefined, { acceptBot: true })).toBe('empty')
  })

  it('detects thread replies', () => {
    expect(isThreadReply({ ts: '2.2', thread_ts: '1.1' })).toBe(true)
    expect(isThreadReply({ ts: '1.1', thread_ts: '1.1' })).toBe(false)
    expect(isThreadReply({ ts: '1.1' })).toBe(false)
  })
})

describe('bot posts', () => {
  const post = { ts: '1.1', channel: 'C0000000001', user: 'U0000000005', bot_id: 'B0000000005', text: 'x' }

  it('accepts top-level posts from a listed bot user or bot id', () => {
    expect(isAcceptedBotPost(post, ['U0000000005'])).toBe(true)
    expect(isAcceptedBotPost(post, ['B0000000005'])).toBe(true)
    expect(isAcceptedBotPost(post, ['U0000000006'])).toBe(false)
    expect(isAcceptedBotPost({ ...post, thread_ts: '0.9' }, ['U0000000005'])).toBe(false)
    expect(isAcceptedBotPost({ ...post, bot_id: undefined }, ['U0000000005'])).toBe(false)
  })

  it('tells a thread reply sent through an app from other posts', () => {
    const reply = { ...post, thread_ts: '0.9' }
    expect(isAppReply(reply)).toBe(true)
    expect(isAppReply(post)).toBe(false)
    expect(isAppReply({ ...reply, bot_id: undefined })).toBe(false)
    expect(isAppReply({ ...reply, user: undefined })).toBe(false)
    expect(isAppReply({ ...reply, subtype: 'bot_message' })).toBe(false)
  })

  it('reads sections, fields, context and link buttons from blocks', () => {
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: '*Export fails*' } },
      { type: 'section', text: { type: 'mrkdwn', text: '*Name*\nAna' } },
      { type: 'section', fields: [{ type: 'mrkdwn', text: '*Severity*\nhigh' }] },
      { type: 'image', image_url: 'https://files.example.com/a.png', alt_text: 'a.png' },
      { type: 'rich_text' },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'Reply in the thread' }] },
      {
        type: 'actions',
        elements: [
          { type: 'button', text: { type: 'plain_text', text: 'Open' }, url: 'https://forms.example.com/1' },
          { type: 'button', text: { type: 'plain_text', text: 'No link' } },
        ],
      },
    ]
    expect(blocksText(blocks)).toBe(
      '*Export fails*\n\n*Name*\nAna\n\n*Severity*\nhigh\n\nReply in the thread\n\n<https://forms.example.com/1|Open>',
    )
    expect(blockImages(blocks)).toEqual([{ name: 'a.png', url: 'https://files.example.com/a.png' }])
    expect(blocksText(undefined)).toBe('')
    expect(blocksText([{ type: 'rich_text' }])).toBe('')
  })
})

describe('slack mrkdwn', () => {
  it('keeps Slack links as links and escapes the rest', () => {
    const text =
      'Report is empty & broken <script> <https://files.slack.com/files-pri/T1-F1/image.png|image.png> see <https://example.com/a?b=1&c=2>'
    expect(slackMrkdwn(text)).toBe(
      'Report is empty &amp; broken &lt;script&gt; <https://files.slack.com/files-pri/T1-F1/image.png|image.png> see <https://example.com/a?b=1&c=2>',
    )
  })

  it('escapes the label and never lets a broadcast or a mention through', () => {
    expect(slackMrkdwn('<https://example.com|a <b> & c>')).toBe(
      '&lt;https://example.com|a &lt;b&gt; &amp; c&gt;',
    )
    expect(slackMrkdwn('<https://example.com|R&D>')).toBe('<https://example.com|R&amp;D>')
    expect(slackMrkdwn('<!channel> <@U0000000001>')).toBe('&lt;!channel&gt; &lt;@U0000000001&gt;')
  })

  it('drops a link cut in half by a summary', () => {
    expect(slackMrkdwn('Broken export <https://files.slack.com/files-pri/T1-F1/ima…')).toBe('Broken export …')
  })
})
