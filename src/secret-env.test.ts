import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readSecretEnv } from './secret-env.js'

const NAME = 'PROPOLIS_RECORDS_TEST_TOKEN'

describe('readSecretEnv', () => {
  let folder: string

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'propolis-secret-'))
  })

  afterEach(() => {
    delete process.env[NAME]
    delete process.env[`${NAME}_FILE`]
    rmSync(folder, { recursive: true })
    vi.restoreAllMocks()
  })

  it('reads the file on every use, so a renewed credential is picked up', () => {
    const file = join(folder, 'token')
    process.env[`${NAME}_FILE`] = file
    writeFileSync(file, 'first\n')
    expect(readSecretEnv('records', NAME)).toBe('first')
    writeFileSync(file, 'second\n')
    expect(readSecretEnv('records', NAME)).toBe('second')
  })

  it('prefers the variable and reads nothing for a name of another kind', () => {
    const file = join(folder, 'token')
    writeFileSync(file, 'from-file')
    process.env[`${NAME}_FILE`] = file
    expect(readSecretEnv('agent', NAME)).toBeUndefined()
    process.env[NAME] = 'from-variable'
    expect(readSecretEnv('records', NAME)).toBe('from-variable')
  })

  it('is empty when the file is missing', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.env[`${NAME}_FILE`] = join(folder, 'missing')
    expect(readSecretEnv('records', NAME)).toBeUndefined()
  })
})
