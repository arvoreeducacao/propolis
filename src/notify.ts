import type { WriteProposal } from './writes/proposals.js'

export interface NudgeItem {
  requestId: string
  line: string
  canPass: boolean
}

export interface ChannelPost {
  channel: string
  text: string
  threadTs?: string
  boardId?: string
}

export interface ThreadFile {
  name: string
  data: Uint8Array
}

export interface ThreadUpload {
  name: string
  url: string
  mimetype?: string
  size?: number
}

export interface ApprovalNotice {
  requestId: string
  approvalId: string
  title: string
  text: string
  linkUrl?: string
  linkLabel?: string
}

export interface Notifier {
  sendDirectMessage(personId: string, text: string): Promise<void>
  postToRequestThread(requestId: string, text: string): Promise<void>
  sendNudge?(personId: string, text: string, items: NudgeItem[]): Promise<void>
  sendApproval?(personId: string, notice: ApprovalNotice): Promise<boolean>
  postToChannel(post: ChannelPost): Promise<string | undefined>
  threadLink(requestId: string): Promise<string | undefined>
  uploadToRequestThread?(requestId: string, files: ThreadFile[]): Promise<ThreadUpload[]>
  showWriteProposal?(proposal: WriteProposal): Promise<PostedCard | undefined>
  refreshWriteProposal?(proposal: WriteProposal): Promise<void>
}

export interface PostedCard {
  channel: string
  ts: string
}

const silent: Notifier = {
  async sendDirectMessage(personId, text) {
    console.log(`[notify] dm to ${personId}: ${text}`)
  },
  async postToRequestThread(requestId, text) {
    console.log(`[notify] thread of ${requestId}: ${text}`)
  },
  async postToChannel({ channel, text }) {
    console.log(`[notify] channel ${channel}: ${text}`)
    return undefined
  },
  async threadLink() {
    return undefined
  },
  async sendApproval(personId, notice) {
    console.log(
      `[notify] approval ${notice.approvalId} of ${notice.requestId} to ${personId}: ${notice.title}`,
    )
    return false
  },
}

let active: Notifier = silent

export function setNotifier(next: Notifier): void {
  active = next
}

export function notifier(): Notifier {
  return active
}

export async function sendNudge(personId: string, text: string, items: NudgeItem[]): Promise<void> {
  const current = notifier()
  if (current.sendNudge) {
    await current.sendNudge(personId, text, items)
    return
  }
  await current.sendDirectMessage(personId, [text, ...items.map((item) => item.line)].join('\n'))
}

export async function sendApproval(personId: string, notice: ApprovalNotice): Promise<boolean> {
  const current = notifier()
  if (current.sendApproval) return current.sendApproval(personId, notice)
  return false
}

export async function showWriteProposal(proposal: WriteProposal): Promise<PostedCard | undefined> {
  const current = notifier()
  return current.showWriteProposal ? current.showWriteProposal(proposal) : undefined
}

export async function refreshWriteProposal(proposal: WriteProposal): Promise<void> {
  const current = notifier()
  if (!current.refreshWriteProposal) return
  await current.refreshWriteProposal(proposal).catch((error: unknown) => {
    console.error('could not update the write card', error instanceof Error ? error.message : error)
  })
}
