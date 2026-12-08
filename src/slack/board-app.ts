import { getBoard, listBoards } from '../domain/boards.js'
import { readSecretEnv } from '../secret-env.js'

export function boardBotToken(boardId: string): string | undefined {
  return readSecretEnv('slack', getBoard(boardId)?.settings.inputs.slackApp?.botTokenEnv)
}

export function boardRelaySecret(boardId: string): string | undefined {
  return readSecretEnv('slack', getBoard(boardId)?.settings.inputs.slackApp?.relaySecretEnv)
}

export interface HostedBoardApp {
  boardId: string
  botToken: string
  appToken: string
}

export function hostedBoardApps(): HostedBoardApp[] {
  return listBoards().flatMap((board) => {
    const slackApp = board.settings.inputs.slackApp
    const botToken = readSecretEnv('slack', slackApp?.botTokenEnv)
    const appToken = readSecretEnv('slack', slackApp?.appTokenEnv)
    return botToken && appToken ? [{ boardId: board.id, botToken, appToken }] : []
  })
}
