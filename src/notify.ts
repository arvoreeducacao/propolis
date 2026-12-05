export interface Notifier {
  sendDirectMessage(personId: string, text: string): Promise<void>
  postToRequestThread(requestId: string, text: string): Promise<void>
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
