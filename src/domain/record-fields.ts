import type { FieldDefinition } from './types.js'

export interface SourceRecord {
  id: string
  label: string
  hint?: string
  properties: Record<string, string>
}

export interface FoundRecord extends SourceRecord {
  fields: Record<string, string>
}

function acceptedValue(definition: FieldDefinition | undefined, value: string | undefined): string {
  if (value === undefined) return ''
  if (definition?.kind !== 'select') return value
  return definition.options?.some((option) => option.value === value) ? value : ''
}

export function fieldsOfRecord(
  field: FieldDefinition,
  record: SourceRecord,
  definitions: FieldDefinition[],
): Record<string, string> {
  const fields: Record<string, string> = { [field.key]: record.label }
  if (field.source?.idField) fields[field.source.idField] = record.id
  for (const [property, target] of Object.entries(field.source?.fill ?? {})) {
    const definition = definitions.find((candidate) => candidate.key === target)
    fields[target] = acceptedValue(definition, record.properties[property])
  }
  return fields
}

export function linkedFields(field: FieldDefinition): string[] {
  return [field.source?.idField, ...Object.values(field.source?.fill ?? {})].filter(
    (key): key is string => key !== undefined,
  )
}

export function detachChangedRecords(
  definitions: FieldDefinition[],
  current: Record<string, string>,
  next: Record<string, string>,
): Record<string, string> {
  const detached = { ...next }
  for (const field of definitions) {
    const idField = field.source?.idField
    if (field.kind !== 'record' || !idField || idField in next) continue
    if (!(field.key in next) || next[field.key] === (current[field.key] ?? '') || !current[idField]) continue
    for (const key of linkedFields(field)) {
      if (!(key in next)) detached[key] = ''
    }
  }
  return detached
}
