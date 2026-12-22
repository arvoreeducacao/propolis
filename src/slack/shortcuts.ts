import { isRestricted } from '../domain/access.js'
import { getBoard, listBoards } from '../domain/boards.js'
import { createRequest } from '../domain/requests.js'
import type { Board, FieldDefinition, Request, RequestType } from '../domain/types.js'
import type { SlackApi, SlackView } from './api.js'
import type { Messages } from './messages.js'
import { titleFromText } from './text.js'

export const GLOBAL_SHORTCUT = 'propolis_new_request'
export const MESSAGE_SHORTCUT = 'propolis_new_request_from_message'
export const MODAL_CALLBACK = 'propolis_new_request_modal'
export const BOARD_ACTION = 'propolis_board'
export const SLASH_COMMAND = '/pedido'

const VALUE = 'value'
const MAX_OPTIONS = 100
const MAX_DESCRIPTION = 3000

interface ModalContext {
  boardId: string
  authorId?: string
  channel?: string
  ts?: string
}

interface StateValue {
  type?: string
  value?: string | null
  selected_option?: { value?: string } | null
  selected_user?: string | null
  selected_date?: string | null
}

export type ViewState = Record<string, Record<string, StateValue>>

export interface SubmittedView {
  private_metadata?: string
  state?: { values?: ViewState }
}

export interface SourceMessage {
  channel: string
  ts: string
  threadTs?: string
  text?: string
  user?: string
  botId?: string
}

export interface ShortcutDeps {
  api: SlackApi
  baseUrl: string
  messages: Messages
  ensurePerson(slackUserId: string): Promise<string>
  plainText(text: string): Promise<string>
}

export interface SubmitResult {
  errors?: Record<string, string>
  request?: Request
  after?: () => Promise<void>
}

function plain(text: string, max = 2000) {
  return { type: 'plain_text', text: Array.from(text).slice(0, max).join(''), emoji: true }
}

function option(value: string, label: string) {
  return { text: plain(label, 75), value: value.slice(0, 150) }
}

function fitsModal(field: FieldDefinition): boolean {
  return field.kind !== 'list' && !field.types && !field.when
}

function missesInModal(board: Board): FieldDefinition[] {
  return board.settings.fields.filter((field) => field.required && !fitsModal(field))
}

function modalTypes(board: Board): RequestType[] {
  const missing = missesInModal(board)
  return board.settings.types.filter((type) => !missing.some((field) => field.types?.includes(type.key)))
}

function takesShortcuts(board: Board): boolean {
  const blocked = missesInModal(board).some((field) => !field.types)
  return board.settings.inputs.form !== false && !isRestricted(board) && !blocked
}

export function formBoards(): Board[] {
  return listBoards().filter(takesShortcuts)
}

function parseContext(raw: string | undefined): ModalContext | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as Partial<ModalContext>
    return typeof parsed.boardId === 'string' ? (parsed as ModalContext) : undefined
  } catch {
    return undefined
  }
}

function emptyModal(messages: Messages): SlackView {
  return {
    type: 'modal',
    callback_id: MODAL_CALLBACK,
    title: plain(messages.form.modalTitle, 24),
    close: plain(messages.form.close, 24),
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: messages.form.noBoards } }],
  }
}

export function buildModal(input: {
  boards: Board[]
  board: Board
  messages: Messages
  context: ModalContext
  title?: string
  description?: string
}): SlackView {
  const { boards, board, messages, context } = input
  const blocks: Record<string, unknown>[] = []

  if (boards.length > 1) {
    blocks.push({
      type: 'input',
      block_id: 'board',
      dispatch_action: true,
      label: plain(messages.form.board),
      element: {
        type: 'static_select',
        action_id: BOARD_ACTION,
        initial_option: option(board.id, board.name),
        options: boards.slice(0, MAX_OPTIONS).map((candidate) => option(candidate.id, candidate.name)),
      },
    })
  }

  blocks.push({
    type: 'input',
    block_id: 'title',
    label: plain(messages.form.title),
    element: {
      type: 'plain_text_input',
      action_id: VALUE,
      max_length: 200,
      ...(input.title ? { initial_value: input.title } : {}),
    },
  })

  const types = modalTypes(board)
  if (types.length > 0) {
    blocks.push({
      type: 'input',
      block_id: 'type',
      optional: true,
      label: plain(messages.form.type),
      element: {
        type: 'static_select',
        action_id: VALUE,
        placeholder: plain(messages.form.choose, 150),
        options: types.slice(0, MAX_OPTIONS).map((type) => option(type.key, type.label)),
      },
    })
  }

  for (const field of board.settings.fields.filter(fitsModal)) {
    const base = {
      type: 'input',
      block_id: `field:${field.key}`,
      optional: !field.required,
      label: plain(field.label),
    }
    if (field.kind === 'select' && field.options?.length) {
      blocks.push({
        ...base,
        element: {
          type: 'static_select',
          action_id: VALUE,
          placeholder: plain(messages.form.choose, 150),
          options: field.options.slice(0, MAX_OPTIONS).map((choice) => option(choice.value, choice.label)),
        },
      })
    } else if (field.kind === 'person') {
      blocks.push({
        ...base,
        element: { type: 'users_select', action_id: VALUE, placeholder: plain(messages.form.choose, 150) },
      })
    } else if (field.kind === 'date') {
      blocks.push({ ...base, element: { type: 'datepicker', action_id: VALUE } })
    } else if (field.kind === 'text' || field.kind === 'record') {
      blocks.push({ ...base, element: { type: 'plain_text_input', action_id: VALUE, max_length: 500 } })
    }
  }

  blocks.push({
    type: 'input',
    block_id: 'description',
    optional: true,
    label: plain(messages.form.description),
    element: {
      type: 'plain_text_input',
      action_id: VALUE,
      multiline: true,
      max_length: MAX_DESCRIPTION,
      ...(input.description ? { initial_value: input.description.slice(0, MAX_DESCRIPTION) } : {}),
    },
  })

  return {
    type: 'modal',
    callback_id: MODAL_CALLBACK,
    private_metadata: JSON.stringify({ ...context, boardId: board.id }),
    title: plain(messages.form.modalTitle, 24),
    submit: plain(messages.form.submit, 24),
    close: plain(messages.form.close, 24),
    blocks,
  }
}

function read(values: ViewState, blockId: string): StateValue | undefined {
  const block = values[blockId]
  return block ? (block[VALUE] ?? Object.values(block)[0]) : undefined
}

function textOf(value: StateValue | undefined): string {
  return (value?.value ?? '').trim()
}

export function createShortcuts(deps: ShortcutDeps) {
  const { api, messages } = deps
  const baseUrl = deps.baseUrl.endsWith('/') ? deps.baseUrl.slice(0, -1) : deps.baseUrl

  function pickBoard(boards: Board[], channel?: string): Board | undefined {
    return boards.find((board) => channel && board.settings.inputs.slackChannelId === channel) ?? boards[0]
  }

  async function openGlobal(input: { triggerId: string; channel?: string; text?: string }): Promise<void> {
    const boards = formBoards()
    const board = pickBoard(boards, input.channel)
    const title = input.text?.trim() ? titleFromText(input.text.trim(), '') : undefined
    const view = board
      ? buildModal({ boards, board, messages, title, context: { boardId: board.id } })
      : emptyModal(messages)
    await api.openView?.(input.triggerId, view)
  }

  async function openFromMessage(input: { triggerId: string; message: SourceMessage }): Promise<void> {
    const boards = formBoards()
    const board = pickBoard(boards, input.message.channel)
    if (!board) {
      await api.openView?.(input.triggerId, emptyModal(messages))
      return
    }
    const text = await deps.plainText(input.message.text ?? '')
    let link: string | undefined
    try {
      link = await api.permalink(input.message.channel, input.message.ts)
    } catch {
      link = undefined
    }
    const description = [text, link ? messages.form.fromMessage(link) : '']
      .filter((part) => part.length > 0)
      .join('\n\n')
    const view = buildModal({
      boards,
      board,
      messages,
      title: text ? titleFromText(text, '') : undefined,
      description,
      context: {
        boardId: board.id,
        authorId: input.message.botId ? undefined : input.message.user,
        channel: input.message.channel,
        ts: input.message.threadTs ?? input.message.ts,
      },
    })
    await api.openView?.(input.triggerId, view)
  }

  async function changeBoard(input: {
    viewId: string
    hash?: string
    view: SubmittedView
    boardId: string
  }): Promise<void> {
    const board = getBoard(input.boardId)
    const context = parseContext(input.view.private_metadata)
    if (!board || !takesShortcuts(board) || !context) return
    const values = input.view.state?.values ?? {}
    const view = buildModal({
      boards: formBoards(),
      board,
      messages,
      title: textOf(read(values, 'title')) || undefined,
      description: textOf(read(values, 'description')) || undefined,
      context: { ...context, boardId: board.id },
    })
    await api.updateView?.(input.viewId, view, input.hash)
  }

  async function submit(input: { userId: string; view: SubmittedView }): Promise<SubmitResult> {
    const context = parseContext(input.view.private_metadata)
    const board = context ? getBoard(context.boardId) : undefined
    if (!context || !board || !takesShortcuts(board)) {
      return { errors: { title: messages.form.boardGone } }
    }
    const values = input.view.state?.values ?? {}
    const errors: Record<string, string> = {}
    const title = textOf(read(values, 'title'))
    if (!title) errors.title = messages.form.required

    const type = read(values, 'type')?.selected_option?.value ?? undefined
    const fields: Record<string, string> = {}
    for (const field of board.settings.fields.filter(fitsModal)) {
      const blockId = `field:${field.key}`
      const value = read(values, blockId)
      let stored = ''
      if (field.kind === 'select') stored = value?.selected_option?.value ?? ''
      else if (field.kind === 'person' && value?.selected_user)
        stored = await deps.ensurePerson(value.selected_user)
      else if (field.kind === 'date') stored = value?.selected_date ?? ''
      else if (field.kind === 'text' || field.kind === 'record') stored = textOf(value)
      if (stored) fields[field.key] = stored
      else if (field.required && field.kind !== 'file') errors[blockId] = messages.form.required
    }
    if (Object.keys(errors).length > 0) return { errors }

    const requesterId = await deps.ensurePerson(context.authorId ?? input.userId)
    const request = createRequest({
      boardId: board.id,
      title,
      description: textOf(read(values, 'description')),
      type: modalTypes(board).find((candidate) => candidate.key === type)?.key,
      fields,
      requesterId,
      origin: 'slack',
    })
    const confirmation = messages.requestCreated(request.id, `${baseUrl}/r/${request.id}`)

    const after = async () => {
      try {
        const channel = await api.openDirectMessage(input.userId)
        if (channel) await api.postMessage({ channel, text: confirmation })
      } catch (error) {
        console.error(
          'could not confirm the shortcut request',
          error instanceof Error ? error.message : error,
        )
      }
      if (context.channel && context.ts) {
        try {
          await api.postMessage({ channel: context.channel, threadTs: context.ts, text: confirmation })
        } catch {
          return
        }
      }
    }
    return { request, after }
  }

  return { openGlobal, openFromMessage, changeBoard, submit }
}
