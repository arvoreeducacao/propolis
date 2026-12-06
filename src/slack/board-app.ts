import { getBoard } from '../domain/boards.js'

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
