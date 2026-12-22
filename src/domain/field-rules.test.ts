import { describe, expect, it } from 'vitest'
import {
  fieldApplies,
  listIssues,
  listLines,
  listRows,
  readList,
  repairConditions,
  startingList,
  writeList,
} from './field-rules.js'
import type { FieldDefinition } from './types.js'

const action: FieldDefinition = {
  key: 'action',
  label: 'What you need',
  kind: 'select',
  types: ['access'],
  options: [
    { value: 'add', label: 'Add' },
    { value: 'remove', label: 'Remove' },
  ],
}
const guests: FieldDefinition = {
  key: 'guests',
  label: 'Guests',
  kind: 'list',
  required: true,
  when: { field: 'action', values: ['add'] },
  list: {
    max: 2,
    columns: [
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'email', label: 'Email', kind: 'email', required: true },
      { key: 'age', label: 'Age', kind: 'select', options: [{ value: 'adult', label: 'Over 18' }] },
    ],
  },
}
const notes: FieldDefinition = { key: 'notes', label: 'Notes', kind: 'text' }
const definitions = [action, guests, notes]
const ana = { name: 'Ana Silva', email: 'ana@example.com', age: 'adult' }

describe('field rules', () => {
  it('a field without limits applies to every request', () => {
    expect(fieldApplies(notes, definitions, undefined, {})).toBe(true)
    expect(fieldApplies(notes, definitions, 'question', {})).toBe(true)
  })

  it('a field limited to types applies only to them', () => {
    expect(fieldApplies(action, definitions, 'access', {})).toBe(true)
    expect(fieldApplies(action, definitions, 'question', {})).toBe(false)
    expect(fieldApplies(action, definitions, undefined, {})).toBe(false)
    expect(fieldApplies({ ...notes, types: [] }, definitions, 'access', {})).toBe(false)
  })

  it('a condition needs the answer and a control field that applies too', () => {
    expect(fieldApplies(guests, definitions, 'access', { action: 'add' })).toBe(true)
    expect(fieldApplies(guests, definitions, 'access', { action: 'remove' })).toBe(false)
    expect(fieldApplies(guests, definitions, 'question', { action: 'add' })).toBe(false)
    expect(fieldApplies(guests, [guests], 'access', { action: 'add' })).toBe(false)
  })

  it('drops a condition that lost its field or its options', () => {
    const control: FieldDefinition = {
      key: 'action',
      label: 'Action',
      kind: 'select',
      options: [
        { value: 'add', label: 'Add' },
        { value: 'swap', label: 'Swap' },
      ],
    }
    const notes: FieldDefinition = {
      key: 'notes',
      label: 'Notes',
      kind: 'text',
      when: { field: 'action', values: ['add', 'swap'] },
    }
    const conditionOf = (fields: FieldDefinition[]) =>
      repairConditions(fields).find((field) => field.key === 'notes')?.when
    expect(conditionOf([control, notes])).toEqual(notes.when)
    expect(conditionOf([{ ...control, options: control.options?.slice(1) }, notes])).toEqual({
      field: 'action',
      values: ['swap'],
    })
    expect(conditionOf([{ ...control, kind: 'text' }, notes])).toBeUndefined()
    expect(conditionOf([notes])).toBeUndefined()
  })

  it('writes a list trimmed and reads it back', () => {
    const raw = writeList([{ name: ' Ana Silva ', email: 'ana@example.com', age: '' }])
    expect(readList(raw)).toEqual([{ name: 'Ana Silva', email: 'ana@example.com' }])
    expect(writeList([])).toBe('')
    for (const broken of ['Ana, Bruno', '{"name":"Ana"}', '[1]', '[{"name":1}]', '[null]', undefined]) {
      expect(readList(broken)).toBeUndefined()
    }
  })

  it('points each issue to its cell', () => {
    expect(listIssues(guests, writeList([ana]))).toEqual([])
    expect(listIssues(guests, writeList([ana, { name: 'Bia', email: 'bia@', age: 'old' }]))).toEqual([
      { code: 'email', item: 1, column: 'email' },
      { code: 'option', item: 1, column: 'age' },
    ])
    expect(listIssues(guests, startingList(guests))).toEqual([
      { code: 'required', item: 0, column: 'name' },
      { code: 'required', item: 0, column: 'email' },
    ])
  })

  it('refuses the wrong amount of items, unknown columns and text that is not a list', () => {
    expect(listIssues(guests, writeList([ana, ana, ana]))).toEqual([{ code: 'too_many' }])
    expect(listIssues(guests, '[]')).toEqual([{ code: 'too_few' }])
    expect(listIssues(guests, writeList([{ ...ana, phone: '1' }]))).toEqual([{ code: 'format' }])
    expect(listIssues(guests, 'Ana')).toEqual([{ code: 'format' }])
  })

  it('reads as lines for an agent and as rows for a spreadsheet', () => {
    const raw = writeList([ana, { name: 'Bia', email: 'bia@example.com' }])
    expect(listLines(guests, raw)).toEqual([
      'Name: Ana Silva; Email: ana@example.com; Age: Over 18',
      'Name: Bia; Email: bia@example.com',
    ])
    expect(listRows(guests, readList(raw) ?? [])).toBe(
      'Ana Silva\tana@example.com\tOver 18\nBia\tbia@example.com\t',
    )
  })
})
