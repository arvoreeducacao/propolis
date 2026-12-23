import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import type { ApiToken } from '../domain/api-tokens.js'

export function onlyReads(token: ApiToken): { annotations?: ToolAnnotations } {
  return token.personId ? { annotations: { readOnlyHint: true } } : {}
}
