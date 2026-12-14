import { beforeEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../db/test-database.js'
import { createBoard } from '../domain/boards.js'
import { clearRequestEventListeners } from '../domain/events.js'
import { getPerson } from '../domain/people.js'
import { findRequestBySlackThread } from '../domain/requests.js'
import type { PostInput, SlackApi } from './api.js'
import { createHandlers } from './handlers.js'
import { messagesFor } from './messages.js'

function setup() {
  const posts: PostInput[] = []
  const api: SlackApi = {
    async postMessage(input) {
      posts.push(input)
      return '9000.1'
    },
    async openDirectMessage(userId) {
      return `D-${userId}`
    },
    async fetchProfile(userId) {
      return { name: `User ${userId}` }
    },
    async permalink(channel, ts) {
      return `https://slack.example.com/archives/${channel}/p${ts.replace('.', '')}`
    },
    async downloadFile() {
      return undefined
    },
    async uploadFiles() {
      return []
    },
    async fileInfo(fileId) {
      return {
        id: fileId,
        mode: 'email',
        url_private: `https://files.slack.com/files-pri/T1-${fileId}/email`,
        subject: 'Fwd: Desativar o livro A Ilha',
        plain_text: 'Olá, time!\nPrecisamos desativar o livro A Ilha até sexta.',
        from: [{ address: 'Editora@Example.com', name: 'Editora Exemplo' }],
      }
    },
  }
  const handlers = createHandlers({
    api,
    baseUrl: 'https://propolis.example.com/',
    botUserId: 'U0000000099',
    messages: messagesFor('en'),
  })
  return { handlers, posts }
}

describe('e-mail sent to the board channel', () => {
  beforeEach(() => {
    openTestDatabase()
    clearRequestEventListeners()
    createBoard({
      id: 'conteudo',
      name: 'Conteúdo',
      prefix: 'CONT-',
      settings: { inputs: { slackChannelId: 'C0000000001' } } as never,
    })
  })

  it('opens a request with the subject as title and the sender as requester', async () => {
    const { handlers, posts } = setup()
    await handlers.onMessage({
      ts: '100.1',
      channel: 'C0000000001',
      subtype: 'bot_message',
      bot_id: 'B0EMAIL',
      text: '',
      files: [{ id: 'F1', mode: 'email', file_access: 'check_file_info', preview_plain_text: 'Olá' }],
    })
    const request = findRequestBySlackThread('C0000000001', '100.1')
    expect(request?.title).toBe('Desativar o livro A Ilha')
    expect(request?.description).toContain('Editora Exemplo <editora@example.com>')
    expect(request?.description).toContain('desativar o livro A Ilha até sexta')
    expect(request?.attachments ?? []).toEqual([])
    expect(getPerson(request?.requesterId ?? '')?.email).toBe('editora@example.com')
    expect(posts[0]?.threadTs).toBe('100.1')
  })

  it('ignores e-mail in a channel without a board', async () => {
    const { handlers } = setup()
    await handlers.onMessage({
      ts: '100.2',
      channel: 'C0000000002',
      subtype: 'bot_message',
      bot_id: 'B0EMAIL',
      files: [{ id: 'F2', mode: 'email' }],
    })
    expect(findRequestBySlackThread('C0000000002', '100.2')).toBeUndefined()
  })
})
