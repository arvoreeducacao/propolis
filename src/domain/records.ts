import { agentFetch } from '../agents/endpoint-guard.js'
import { readSecretEnv } from '../secret-env.js'
import { type FoundRecord, fieldsOfRecord, type SourceRecord } from './record-fields.js'
import type { FieldDefinition, RecordSource } from './types.js'

export const MAX_RECORDS = 10
const LOOKUP_TIMEOUT_MS = 8000
const MAX_VALUE_CHARS = 2000

export class RecordSourceError extends Error {}

function textOf(value: unknown): string | undefined {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text.length > 0 ? text.slice(0, MAX_VALUE_CHARS) : undefined
}

export function readRecords(payload: unknown): SourceRecord[] {
  const list = (payload as { records?: unknown } | null)?.records
  if (!Array.isArray(list)) throw new RecordSourceError('the source did not answer with a list of records')
  const records: SourceRecord[] = []
  for (const item of list) {
    const raw = (item ?? {}) as Record<string, unknown>
    const id = textOf(raw.id)
    const label = textOf(raw.label)
    if (!id || !label) continue
    const properties: Record<string, string> = {}
    for (const [key, value] of Object.entries((raw.properties ?? {}) as Record<string, unknown>)) {
      const text = textOf(value)
      if (text !== undefined) properties[key] = text
    }
    records.push({ id, label, hint: textOf(raw.hint), properties })
    if (records.length === MAX_RECORDS) break
  }
  return records
}

function searchUrl(source: RecordSource, query: string): string {
  const url = new URL(source.url)
  url.searchParams.set('q', query)
  return url.toString()
}

export async function findRecords(
  field: FieldDefinition,
  query: string,
  definitions: FieldDefinition[] = [],
  fetchImpl: typeof fetch = agentFetch,
): Promise<FoundRecord[]> {
  const source = field.source
  if (field.kind !== 'record' || !source) throw new RecordSourceError('this field has no source')
  const token = readSecretEnv('records', source.tokenEnv)
  if (source.tokenEnv && !token) throw new RecordSourceError('the token of the source is not set')
  let response: Response
  try {
    response = await fetchImpl(searchUrl(source, query), {
      headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      redirect: 'manual',
    })
  } catch (error) {
    console.error('record source unreachable', error instanceof Error ? error.message : error)
    throw new RecordSourceError('the source did not answer')
  }
  if (!response.ok) throw new RecordSourceError(`the source answered ${response.status}`)
  const payload = await response.json().catch(() => undefined)
  return readRecords(payload).map((record) => ({
    ...record,
    fields: fieldsOfRecord(field, record, definitions),
  }))
}
