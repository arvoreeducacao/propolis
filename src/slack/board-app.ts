import { getBoard, listBoards } from '../domain/boards.js'

function envValue(name: string | undefined): string | undefined {
  if (!name) return undefined
  const value = process.env[name]
  return value && value.length > 0 ? value : undefined
}

export function boardBotToken(boardId: string): string | undefined {
  return envValue(getBoard(boardId)?.settings.inputs.slackApp?.botTokenEnv)
}

export function boardRelaySecret(boardId: string): string | undefined {
  return envValue(getBoard(boardId)?.settings.inputs.slackApp?.relaySecretEnv)
}

export interface HostedBoardApp {
  boardId: string
  botToken: string
  appToken: string
}

export function hostedBoardApps(): HostedBoardApp[] {
  return listBoards().flatMap((board) => {
    const slackApp = board.settings.inputs.slackApp
    const botToken = envValue(slackApp?.botTokenEnv)
    const appToken = envValue(slackApp?.appTokenEnv)
    return botToken && appToken ? [{ boardId: board.id, botToken, appToken }] : []
  })
}
