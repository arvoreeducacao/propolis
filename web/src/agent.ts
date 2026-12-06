import type { Board, PublicPerson } from './api.js'
import { isHttpUrl } from './format.js'

export function agentPicture(board?: Board): string | undefined {
  const url = board?.settings.agent?.slackIconUrl
  return isHttpUrl(url) ? url : undefined
}

export function agentName(board?: Board): string | undefined {
  return board?.settings.agent?.name || undefined
}

export function isBotPerson(board: Board | undefined, person: PublicPerson | undefined): boolean {
  const ids = board?.settings.inputs.slackBotUserIds ?? []
  return Boolean(person?.slackUserId && ids.includes(person.slackUserId))
}
