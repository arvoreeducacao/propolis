import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { migrations } from './schema.js'
import { openSqliteDatabase, snapshotSqlite } from './sqlite.js'

describe('sqlite', () => {
  const folders: string[] = []

  function folder(): string {
    const path = mkdtempSync(join(tmpdir(), 'propolis-sqlite-'))
    folders.push(path)
    return path
  }

  afterEach(() => {
    for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true })
  })

  it('keeps the order of rule marks written before they had an id', () => {
    const path = join(folder(), 'old.sqlite')
    const old = new DatabaseSync(path)
    for (const step of migrations('sqlite').slice(0, 3)) old.exec(step)
    old.exec('CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (3);')
    const insert = old.prepare('INSERT INTO rule_marks (request_id, rule, at) VALUES (?, ?, ?)')
    insert.run('board:tech', 'rotation:b', '2030-01-07T09:00:00.000Z')
    insert.run('board:tech', 'rotation:a', '2030-01-07T08:00:00.000Z')
    old.close()

    const db = openSqliteDatabase(path)
    expect(db.prepare('SELECT version FROM schema_version').get()).toEqual({
      version: migrations('sqlite').length,
    })
    expect(db.prepare('SELECT id, rule FROM rule_marks ORDER BY id').all()).toEqual([
      { id: 1, rule: 'rotation:b' },
      { id: 2, rule: 'rotation:a' },
    ])
    db.close()
  })

  it('takes a snapshot without changing the source file', () => {
    const base = folder()
    const source = openSqliteDatabase(join(base, 'live.sqlite'))
    source.prepare("INSERT INTO people (id, name, created_at) VALUES ('p1', 'Ana', '2030-01-07')").run()
    snapshotSqlite(join(base, 'live.sqlite'), join(base, 'snapshot.sqlite'))
    source.prepare("INSERT INTO people (id, name, created_at) VALUES ('p2', 'Bruno', '2030-01-07')").run()
    const snapshot = openSqliteDatabase(join(base, 'snapshot.sqlite'))
    expect(snapshot.prepare('SELECT id FROM people').all()).toEqual([{ id: 'p1' }])
    expect(source.prepare('SELECT COUNT(*) AS n FROM people').get()).toEqual({ n: 2 })
    snapshot.close()
    source.close()
  })
})
