import type { FieldDefinition, ListColumn } from './types.js'

export type ListItem = Record<string, string>

export type FieldIssueCode = 'required' | 'email' | 'option' | 'format' | 'too_few' | 'too_many' | 'too_long'

export interface FieldIssue {
  code: FieldIssueCode
  item?: number
  column?: string
}

export const MAX_LIST_ITEMS = 20
export const MAX_CELL_LENGTH = 200
export const MAX_FIELD_LENGTH = 2000

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const ISSUE_TEXT: Record<FieldIssueCode, string> = {
  required: 'required',
  email: 'must be an email address',
  option: 'unknown option',
  format: 'must be a JSON array of objects with the columns of the field',
  too_few: 'too few items',
  too_many: 'too many items',
  too_long: 'too long',
}

export function fieldApplies(
  field: FieldDefinition,
  definitions: FieldDefinition[],
  type: string | undefined,
  values: Record<string, string>,
): boolean {
  if (field.types && !(type && field.types.includes(type))) return false
  const { when } = field
  if (!when) return true
  const control = definitions.find((candidate) => candidate.key === when.field && candidate.key !== field.key)
  if (!control || control.when || !fieldApplies(control, definitions, type, values)) return false
  return when.values.includes(values[control.key] ?? '')
}

export function repairConditions(fields: FieldDefinition[]): FieldDefinition[] {
  return fields.map((field) => {
    const { when } = field
    if (!when) return field
    const control = fields.find((candidate) => candidate.key === when.field && candidate.key !== field.key)
    const options = control?.kind === 'select' && !control.when ? (control.options ?? []) : []
    const values = when.values.filter((value) => options.some((option) => option.value === value))
    if (values.length === when.values.length) return field
    return { ...field, when: values.length > 0 ? { ...when, values } : undefined }
  })
}

export function listBounds(field: FieldDefinition): { min: number; max: number } {
  const max = Math.min(field.list?.max ?? MAX_LIST_ITEMS, MAX_LIST_ITEMS)
  return { min: Math.min(Math.max(field.list?.min ?? 1, 1), max), max }
}

export function readList(raw: string | undefined): ListItem[] | undefined {
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return undefined
    const valid = parsed.every(
      (item) =>
        item !== null &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        Object.values(item).every((value) => typeof value === 'string'),
    )
    return valid ? (parsed as ListItem[]) : undefined
  } catch {
    return undefined
  }
}

export function writeList(items: ListItem[]): string {
  if (items.length === 0) return ''
  return JSON.stringify(
    items.map((item) =>
      Object.fromEntries(
        Object.entries(item)
          .map(([key, value]) => [key, value.trim()] as const)
          .filter(([, value]) => value !== ''),
      ),
    ),
  )
}

export function startingList(field: FieldDefinition): string {
  if (field.kind !== 'list' || !field.required) return ''
  return writeList(Array.from({ length: listBounds(field).min }, () => ({})))
}

export function cellIssue(column: ListColumn, raw: string | undefined): FieldIssueCode | undefined {
  const value = raw?.trim() ?? ''
  if (!value) return column.required ? 'required' : undefined
  if (value.length > MAX_CELL_LENGTH) return 'too_long'
  if (column.kind === 'email' && !EMAIL.test(value)) return 'email'
  if (column.kind === 'select' && !column.options?.some((option) => option.value === value)) return 'option'
  return undefined
}

export function listIssues(field: FieldDefinition, raw: string): FieldIssue[] {
  const columns = field.list?.columns ?? []
  const items = readList(raw)
  if (!items) return [{ code: 'format' }]
  const { min, max } = listBounds(field)
  if (items.length < min) return [{ code: 'too_few' }]
  if (items.length > max) return [{ code: 'too_many' }]
  const known = new Set(columns.map((column) => column.key))
  if (items.some((item) => Object.keys(item).some((key) => !known.has(key)))) return [{ code: 'format' }]
  return items.flatMap((item, index) =>
    columns.flatMap((column) => {
      const code = cellIssue(column, item[column.key])
      return code ? [{ code, item: index, column: column.key }] : []
    }),
  )
}

export function listIssueTexts(field: FieldDefinition, raw: string): string[] {
  return listIssues(field, raw).map(({ code, item, column }) => {
    const place = item === undefined ? '' : `[${item}].${column}`
    return `${field.key}${place}: ${ISSUE_TEXT[code]}`
  })
}

export function cellText(column: ListColumn, item: ListItem): string {
  const value = item[column.key] ?? ''
  if (column.kind !== 'select') return value
  return column.options?.find((option) => option.value === value)?.label ?? value
}

export function listLines(field: FieldDefinition, raw: string): string[] | undefined {
  const items = readList(raw)
  const columns = field.list?.columns
  if (!items || !columns) return undefined
  return items.map((item) =>
    columns
      .map((column) => [column.label, cellText(column, item)] as const)
      .filter(([, value]) => value !== '')
      .map(([label, value]) => `${label}: ${value}`)
      .join('; '),
  )
}

export interface ShownColumn {
  key: string
  label: string
  text: (item: ListItem) => string
}

export function shownColumns(field: FieldDefinition): ShownColumn[] {
  return (field.list?.columns ?? []).flatMap((column) => {
    const { guide } = column
    const shown = { key: column.key, label: column.label, text: (item: ListItem) => cellText(column, item) }
    if (!guide) return [shown]
    const text = (item: ListItem) => guide.values[item[column.key] ?? ''] ?? ''
    return [shown, { key: `${column.key}:guide`, label: guide.label, text }]
  })
}

export function listRows(field: FieldDefinition, items: ListItem[]): string {
  const columns = shownColumns(field)
  return items
    .map((item) => columns.map((column) => column.text(item).replace(/\s+/g, ' ')).join('\t'))
    .join('\n')
}
