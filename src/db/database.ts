import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const MIGRATIONS: string[] = [
  `
  CREATE TABLE boards (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    prefix TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL DEFAULT '',
    settings TEXT NOT NULL,
    next_number INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE TABLE requests (
    id TEXT PRIMARY KEY,
    board_id TEXT NOT NULL REFERENCES boards(id),
    number INTEGER NOT NULL,
    stage TEXT NOT NULL,
    owner_id TEXT,
    requester_id TEXT NOT NULL,
    slack_channel TEXT,
    slack_thread_ts TEXT,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
  );
  CREATE INDEX requests_board_stage ON requests (board_id, stage);
  CREATE INDEX requests_owner ON requests (owner_id);
  CREATE INDEX requests_requester ON requests (requester_id);
  CREATE UNIQUE INDEX requests_slack_thread ON requests (slack_channel, slack_thread_ts);
  CREATE TABLE activities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id TEXT NOT NULL REFERENCES requests(id),
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    actor_id TEXT,
    voice TEXT,
    origin TEXT,
    slack_ts TEXT,
    data TEXT NOT NULL
  );
  CREATE INDEX activities_request ON activities (request_id, id);
  CREATE UNIQUE INDEX activities_slack_ts ON activities (request_id, slack_ts) WHERE slack_ts IS NOT NULL;
  CREATE TABLE people (
    id TEXT PRIMARY KEY,
    slack_user_id TEXT UNIQUE,
    name TEXT NOT NULL,
    email TEXT,
    avatar_url TEXT,
    slack_user_token TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people(id),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE api_tokens (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    board_id TEXT,
    created_at TEXT NOT NULL,
    revoked_at TEXT
  );
  CREATE TABLE deliveries (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    event TEXT NOT NULL,
    endpoint TEXT NOT NULL,
    status TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    message_id TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE rule_marks (
    request_id TEXT NOT NULL,
    rule TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (request_id, rule, at)
  );
  `,
  `
  CREATE TABLE external_references (
    origin TEXT NOT NULL,
    reference TEXT NOT NULL,
    request_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (origin, reference)
  );
  CREATE INDEX external_references_request ON external_references (request_id);
  `,
  `
  CREATE TABLE initiatives (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    starts_on TEXT NOT NULL,
    ends_on TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    links TEXT NOT NULL DEFAULT '[]',
    next_number INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    archived_at TEXT
  );
  CREATE TABLE initiative_streams (
    id TEXT PRIMARY KEY,
    initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    waiting_on TEXT,
    at_risk INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX initiative_streams_initiative ON initiative_streams (initiative_id, position);
  CREATE TABLE initiative_tasks (
    id TEXT PRIMARY KEY,
    initiative_id TEXT NOT NULL REFERENCES initiatives(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    stream_id TEXT REFERENCES initiative_streams(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    owner_id TEXT,
    week TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    size TEXT,
    blocked_reason TEXT,
    depends_on TEXT NOT NULL DEFAULT '',
    cautions TEXT NOT NULL DEFAULT '',
    stretch INTEGER NOT NULL DEFAULT 0,
    pull_request_url TEXT,
    checklist TEXT NOT NULL DEFAULT '[]',
    links TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX initiative_tasks_number ON initiative_tasks (initiative_id, number);
  CREATE INDEX initiative_tasks_owner ON initiative_tasks (owner_id);
  CREATE TABLE initiative_task_requests (
    task_id TEXT NOT NULL REFERENCES initiative_tasks(id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (task_id, request_id)
  );
  CREATE INDEX initiative_task_requests_request ON initiative_task_requests (request_id);
  CREATE TABLE initiative_task_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES initiative_tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    actor_id TEXT,
    origin TEXT,
    data TEXT NOT NULL
  );
  CREATE INDEX initiative_task_events_task ON initiative_task_events (task_id, id);
  CREATE TABLE milestones (
    id TEXT PRIMARY KEY,
    initiative_id TEXT REFERENCES initiatives(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    due_on TEXT NOT NULL,
    owner_id TEXT,
    status TEXT NOT NULL DEFAULT 'planned',
    notes TEXT NOT NULL DEFAULT '',
    url TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX milestones_due ON milestones (due_on);
  `,
]

let current: DatabaseSync | undefined

export function openDatabase(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
  migrate(db)
  return db
}

function migrate(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)')
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined
  let version = row?.version ?? 0
  if (!row) db.prepare('INSERT INTO schema_version (version) VALUES (0)').run()
  while (version < MIGRATIONS.length) {
    const migration = MIGRATIONS[version] as string
    transaction(db, () => {
      db.exec(migration)
      db.prepare('UPDATE schema_version SET version = ?').run(version + 1)
    })
    version += 1
  }
}

export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = operation()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function setDatabase(db: DatabaseSync): void {
  current = db
}

export function database(): DatabaseSync {
  if (!current) throw new Error('database not initialized')
  return current
}
