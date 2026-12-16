import { slackUserIdOf } from '../domain/people.js'
import { localParts } from '../rules/time.js'
import type { WriteProposal } from '../writes/proposals.js'
import type { Block } from './card.js'
import type { WriteMessages } from './messages.js'
import { escapeSlackText } from './text.js'

export const CONFIRM_WRITES_ACTION = 'propolis_writes_confirm'
export const CANCEL_WRITES_ACTION = 'propolis_writes_cancel'

const SECTION_LIMIT = 2900

export interface WriteCard {
  text: string
  blocks: Block[]
}

export interface WriteCardInput {
  proposal: WriteProposal
  system: string
  baseUrl: string
  timeZone: string
  messages: WriteMessages
}

function cut(text: string): string {
  const chars = Array.from(text)
  return chars.length <= SECTION_LIMIT ? text : `${chars.slice(0, SECTION_LIMIT - 1).join('')}…`
}

function section(text: string): Block {
  return { type: 'section', text: { type: 'mrkdwn', text: cut(text) } }
}

function personMention(personId: string | undefined): string {
  if (!personId) return '?'
  const slackId = slackUserIdOf(personId)
  return slackId ? `<@${slackId}>` : escapeSlackText(personId)
}

function deadline(iso: string, timeZone: string): string {
  const parts = localParts(new Date(iso), timeZone)
  const [, month, day] = parts.dateKey.split('-')
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${day}/${month} ${pad(parts.hour)}:${pad(parts.minute)}`
}

function settledLines(input: WriteCardInput): string[] {
  const { proposal, system, messages } = input
  const by = personMention(proposal.decidedBy)
  const label = escapeSlackText(proposal.label)
  if (proposal.status === 'running') return [messages.running(by, system), label]
  if (proposal.status === 'cancelled') return [messages.cancelled(by, system), label]
  if (proposal.status === 'superseded') return [messages.superseded(system), label]
  if (proposal.status === 'expired') return [messages.expired(system), label]
  if (proposal.status === 'interrupted') return [messages.interrupted(system), label]
  const failed = proposal.outcomes.findIndex((outcome) => !outcome.ok)
  if (proposal.status === 'done' || failed < 0) return [messages.done(by), label]
  const outcome = proposal.outcomes[failed]
  return [
    messages.failed(by, system, failed + 1, proposal.calls.length),
    label,
    messages.answered(system, escapeSlackText(outcome?.message ?? '')),
    failed === 0 ? messages.nothingChanged(system) : messages.partlyDone(failed),
  ]
}

function callList(proposal: WriteProposal): Block {
  const lines = proposal.calls.map((call, index) => `${index + 1}. \`${call.method} ${call.path}\``)
  return { type: 'context', elements: [{ type: 'mrkdwn', text: cut(lines.join('\n')) }] }
}

export function writeCard(input: WriteCardInput): WriteCard {
  const { proposal, system, messages } = input
  const baseUrl = input.baseUrl.replace(/\/$/, '')
  const context: Block = {
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text: `${escapeSlackText(proposal.requestId)} · ${messages.steps(proposal.calls.length)} · <${baseUrl}/r/${encodeURIComponent(proposal.requestId)}|${messages.open}>`,
      },
    ],
  }
  if (proposal.status !== 'pending') {
    const lines = settledLines(input)
    return { text: lines.join('\n'), blocks: [section(lines.join('\n')), context] }
  }
  const lines = [
    messages.pendingTitle(system),
    escapeSlackText(proposal.label),
    messages.pendingFooter(
      system,
      slackUserIdOf(proposal.requesterId),
      deadline(proposal.expiresAt, input.timeZone),
    ),
  ]
  return {
    text: lines.join('\n'),
    blocks: [
      section(lines.join('\n')),
      callList(proposal),
      context,
      {
        type: 'actions',
        block_id: `writes:${proposal.id}`,
        elements: [
          {
            type: 'button',
            action_id: CONFIRM_WRITES_ACTION,
            style: 'primary',
            text: { type: 'plain_text', text: messages.confirm },
            value: proposal.id,
          },
          {
            type: 'button',
            action_id: CANCEL_WRITES_ACTION,
            text: { type: 'plain_text', text: messages.cancel },
            value: proposal.id,
          },
        ],
      },
    ],
  }
}
