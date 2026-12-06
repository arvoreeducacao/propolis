export interface NudgeItem {
  requestId: string
  line: string
  canPass: boolean
}

export interface Notifier {
  sendDirectMessage(personId: string, text: string): Promise<void>
  postToRequestThread(requestId: string, text: string): Promise<void>
  sendNudge?(personId: string, text: string, items: NudgeItem[]): Promise<void>
}

const silent: Notifier = {
  async sendDirectMessage(personId, text) {
    console.log(`[notify] dm to ${personId}: ${text}`)
  },
  async postToRequestThread(requestId, text) {
    console.log(`[notify] thread of ${requestId}: ${text}`)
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
