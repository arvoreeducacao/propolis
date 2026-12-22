import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { detachChangedRecords, fieldsOfRecord } from './record-fields.js'
import { findRecords, RecordSourceError, readRecords } from './records.js'
import type { FieldDefinition } from './types.js'

const customer = (url = 'http://localhost/customers'): FieldDefinition => ({
  key: 'customer',
  label: 'Customer',
  kind: 'record',
  source: {
    url,
    tokenEnv: 'PROPOLIS_RECORDS_TEST_TOKEN',
    idField: 'customer_id',
    fill: { account_manager: 'manager', tier: 'tier' },
  },
})
const definitions: FieldDefinition[] = [
  customer(),
  { key: 'customer_id', label: 'Code', kind: 'text' },
  { key: 'manager', label: 'Manager', kind: 'text' },
  { key: 'tier', label: 'Tier', kind: 'select', options: [{ value: 'gold', label: 'Gold' }] },
]

describe('findRecords', () => {
  let server: Server
  let url: string
  let answer: { status: number; body: unknown }
  let seen: { url?: string; authorization?: string }

  beforeEach(async () => {
    answer = { status: 200, body: { records: [] } }
    seen = {}
    server = createServer((request, response) => {
      seen = { url: request.url, authorization: request.headers.authorization }
      response.writeHead(answer.status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(answer.body))
    })
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
    url = `http://localhost:${(server.address() as AddressInfo).port}/customers`
    process.env.AGENT_ALLOWED_HOSTS = 'localhost'
    process.env.PROPOLIS_RECORDS_TEST_TOKEN = 'test-token'
  })

  afterEach(async () => {
    delete process.env.AGENT_ALLOWED_HOSTS
    delete process.env.PROPOLIS_RECORDS_TEST_TOKEN
    await new Promise((resolve) => server.close(resolve))
  })

  it('asks the source with the token and answers with the fields ready to save', async () => {
    answer.body = {
      records: [
        {
          id: 102,
          label: ' Example Ltd - Springfield ',
          hint: 'Example Group',
          properties: { account_manager: 'Ana', tier: 'silver', seats: 30, nested: {} },
        },
        { id: 'no-label' },
      ],
    }
    const records = await findRecords(customer(url), 'example & co', definitions)
    expect(seen).toEqual({ url: '/customers?q=example+%26+co', authorization: 'Bearer test-token' })
    expect(records).toEqual([
      {
        id: '102',
        label: 'Example Ltd - Springfield',
        hint: 'Example Group',
        properties: { account_manager: 'Ana', tier: 'silver', seats: '30' },
        fields: { customer: 'Example Ltd - Springfield', customer_id: '102', manager: 'Ana', tier: '' },
      },
    ])
  })

  it('fails without telling the answer of the source', async () => {
    answer = { status: 500, body: { secret: 'inside' } }
    await expect(findRecords(customer(url), 'example')).rejects.toThrow('the source answered 500')
    answer = { status: 302, body: {} }
    await expect(findRecords(customer(url), 'example')).rejects.toThrow('the source answered 302')
    answer = { status: 200, body: { items: [] } }
    await expect(findRecords(customer(url), 'example')).rejects.toBeInstanceOf(RecordSourceError)
    delete process.env.PROPOLIS_RECORDS_TEST_TOKEN
    await expect(findRecords(customer(url), 'example')).rejects.toThrow('the token of the source is not set')
  })

  it('calls no host outside the allowed list', async () => {
    process.env.AGENT_ALLOWED_HOSTS = 'crm.example.com'
    await expect(findRecords(customer(url), 'example')).rejects.toThrow('the source did not answer')
    expect(seen).toEqual({})
  })
})

describe('record fields', () => {
  it('keeps at most 10 records', () => {
    const records = Array.from({ length: 14 }, (_, index) => ({ id: index + 1, label: `Record ${index}` }))
    expect(readRecords({ records })).toHaveLength(10)
  })

  it('copies a list value only when the list has it', () => {
    const record = { id: '1', label: 'Example', properties: { tier: 'gold' } }
    expect(fieldsOfRecord(customer(), record, definitions)).toEqual({
      customer: 'Example',
      customer_id: '1',
      manager: '',
      tier: 'gold',
    })
  })

  it('clears the id and the copied fields when the name is changed by hand', () => {
    const current = { customer: 'Example', customer_id: '1', manager: 'Ana' }
    expect(detachChangedRecords(definitions, current, { customer: 'Other', manager: 'Bia' })).toEqual({
      customer: 'Other',
      customer_id: '',
      manager: 'Bia',
      tier: '',
    })
    expect(detachChangedRecords(definitions, current, { customer: 'Example' })).toEqual({
      customer: 'Example',
    })
    expect(detachChangedRecords(definitions, current, { manager: 'Bia' })).toEqual({ manager: 'Bia' })
    expect(detachChangedRecords(definitions, {}, { customer: 'Typed' })).toEqual({ customer: 'Typed' })
    const linked = { customer: 'Next', customer_id: '2' }
    expect(detachChangedRecords(definitions, current, linked)).toEqual(linked)
  })
})
