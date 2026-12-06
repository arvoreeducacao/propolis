import { describe, expect, it } from 'vitest'
import { postgresOptions } from './database.js'
import { connectionSettings } from './postgres-connection.js'

const signed: Record<string, unknown>[] = []
const tools = {
  signer: async (target: Record<string, unknown>) => {
    signed.push(target)
    let count = 0
    return {
      getAuthToken: async () => {
        count += 1
        return `token-${count}`
      },
    }
  },
  certificates: async () => ['rds-ca'],
}

describe('postgres connection settings', () => {
  it('passes the address as it is without IAM', async () => {
    const settings = await connectionSettings({
      url: 'postgres://user:secret@db.example.com:5432/board',
      statementTimeoutMs: 1000,
    })
    expect(settings.connectionString).toBe('postgres://user:secret@db.example.com:5432/board')
    expect(settings).not.toHaveProperty('password')
  })

  it('signs a new token for every connection and verifies the server certificate with IAM', async () => {
    const settings = await connectionSettings(
      {
        url: 'postgres://board_app@db.example.com:6432/board',
        statementTimeoutMs: 1000,
        iamRegion: 'us-east-1',
      },
      tools,
    )
    expect(signed.at(-1)).toEqual({
      hostname: 'db.example.com',
      port: 6432,
      username: 'board_app',
      region: 'us-east-1',
    })
    expect(settings).toMatchObject({
      host: 'db.example.com',
      port: 6432,
      user: 'board_app',
      database: 'board',
    })
    expect(settings).not.toHaveProperty('connectionString')
    expect(settings.ssl).toEqual({ ca: ['rds-ca'], rejectUnauthorized: true })
    const password = settings.password as () => Promise<string>
    expect(await password()).toBe('token-1')
    expect(await password()).toBe('token-2')
  })

  it('uses the default port and refuses an address with a password or without a database under IAM', async () => {
    const settings = await connectionSettings(
      {
        url: 'postgresql://board_app@db.example.com/board',
        statementTimeoutMs: 1000,
        iamRegion: 'sa-east-1',
      },
      tools,
    )
    expect(settings.port).toBe(5432)
    await expect(
      connectionSettings(
        {
          url: 'postgres://board_app:secret@db.example.com/board',
          statementTimeoutMs: 1000,
          iamRegion: 'sa-east-1',
        },
        tools,
      ),
    ).rejects.toThrow('must not hold a password')
    await expect(
      connectionSettings(
        { url: 'postgres://board_app@db.example.com', statementTimeoutMs: 1000, iamRegion: 'sa-east-1' },
        tools,
      ),
    ).rejects.toThrow('must name the host, the user and the database')
  })

  it('needs a region to turn IAM on', () => {
    expect(postgresOptions({})).toEqual({})
    expect(postgresOptions({ databaseIamAuth: false, databaseIamRegion: 'us-east-1' })).toEqual({})
    expect(postgresOptions({ databaseIamAuth: true, databaseIamRegion: 'us-east-1' })).toEqual({
      iamRegion: 'us-east-1',
    })
    expect(() => postgresOptions({ databaseIamAuth: true })).toThrow('DATABASE_IAM_REGION')
  })
})
