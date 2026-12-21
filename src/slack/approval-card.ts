import type { ApprovalDecision } from '../domain/approvals.js'
import type { ApprovalNotice } from '../notify.js'
import { localParts } from '../rules/time.js'
import type { Block } from './card.js'
import type { ApprovalMessages } from './messages.js'
import { escapeSlackText } from './text.js'

export const APPROVE_ACTION = 'propolis_approval_approve'
export const DECLINE_ACTION = 'propolis_approval_decline'

const SECTION_LIMIT = 3000
const HEADER_LIMIT = 150
const BUTTON_TEXT_LIMIT = 75

export interface ApprovalButtonValue {
  requestId: string
  approvalId: string
  inThread?: boolean
}

export interface ApprovalCard {
  text: string
  blocks: Block[]
}

function cut(text: string, max: number): string {
  const chars = Array.from(text)
  return chars.length <= max ? text : `${chars.slice(0, max - 1).join('')}…`
}

export function approvalButtonValue(
  notice: Pick<ApprovalNotice, 'requestId' | 'approvalId'>,
  inThread = false,
): string {
  return JSON.stringify({
    requestId: notice.requestId,
    approvalId: notice.approvalId,
    ...(inThread ? { inThread: true } : {}),
  })
}

export function parseApprovalButtonValue(value: string | undefined): ApprovalButtonValue | undefined {
  if (!value) return undefined
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>
    if (typeof parsed.requestId === 'string' && typeof parsed.approvalId === 'string') {
      return {
        requestId: parsed.requestId,
        approvalId: parsed.approvalId,
        ...(parsed.inThread === true ? { inThread: true } : {}),
      }
    }
  } catch {
    return undefined
  }
  return undefined
}

export function decisionTime(at: Date, timeZone: string): string {
  const parts = localParts(at, timeZone)
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`
}

export function approvalCard(input: {
  notice: ApprovalNotice
  baseUrl: string
  messages: ApprovalMessages
  approverSlackId?: string
  decided?: { decision: ApprovalDecision; time: string }
}): ApprovalCard {
  const { notice, messages, approverSlackId } = input
  const baseUrl = input.baseUrl.endsWith('/') ? input.baseUrl.slice(0, -1) : input.baseUrl
  const requestUrl = `${baseUrl}/r/${encodeURIComponent(notice.requestId)}`
  const approver = approverSlackId ? `<@${approverSlackId}>` : undefined
  const heading = approver ? messages.threadHeading(notice.requestId) : messages.heading(notice.requestId)
  const blocks: Block[] = [
    { type: 'header', text: { type: 'plain_text', text: cut(heading, HEADER_LIMIT), emoji: true } },
  ]
  if (approver && !input.decided) {
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: messages.askApprover(approver) } })
  }
  blocks.push(
    {
      type: 'section',
      text: { type: 'mrkdwn', text: cut(`*${escapeSlackText(notice.title)}*`, SECTION_LIMIT) },
    },
    { type: 'section', text: { type: 'mrkdwn', text: cut(escapeSlackText(notice.text), SECTION_LIMIT) } },
  )
  if (notice.linkUrl) {
    const label = escapeSlackText(notice.linkLabel ?? notice.linkUrl)
    blocks.push({ type: 'section', text: { type: 'mrkdwn', text: `<${notice.linkUrl}|${label}>` } })
  }
  blocks.push({
    type: 'context',
    elements: [
      { type: 'mrkdwn', text: `${escapeSlackText(notice.requestId)} · <${requestUrl}|${messages.open}>` },
    ],
  })
  if (input.decided) {
    const { decision, time } = input.decided
    const line = approver
      ? decision === 'approved'
        ? messages.approvedBy(approver, time)
        : messages.declinedBy(approver, time)
      : decision === 'approved'
        ? messages.approvedByYou(time)
        : messages.declinedByYou(time)
    blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: line }] })
  } else {
    const value = approvalButtonValue(notice, Boolean(approver))
    blocks.push({
      type: 'actions',
      block_id: `approval:${notice.approvalId}`,
      elements: [
        {
          type: 'button',
          action_id: APPROVE_ACTION,
          style: 'primary',
          text: { type: 'plain_text', text: cut(messages.approve, BUTTON_TEXT_LIMIT), emoji: true },
          value,
          confirm: {
            title: { type: 'plain_text', text: messages.confirmTitle },
            text: { type: 'plain_text', text: messages.confirmText },
            confirm: { type: 'plain_text', text: messages.confirmApprove },
            deny: { type: 'plain_text', text: messages.confirmCancel },
          },
        },
        {
          type: 'button',
          action_id: DECLINE_ACTION,
          text: { type: 'plain_text', text: cut(messages.decline, BUTTON_TEXT_LIMIT), emoji: true },
          value,
        },
      ],
    })
  }
  const text = escapeSlackText(`${heading}: ${notice.title}`)
  if (!approver || input.decided) return { text, blocks }
  return { text: `${messages.askApprover(approver)} ${text}`, blocks }
}
