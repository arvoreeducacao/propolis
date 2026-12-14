import { randomUUID } from 'node:crypto'
import { database } from '../db/database.js'

export const MAX_KNOWLEDGE_TITLE = 200
export const MAX_KNOWLEDGE_SUMMARY = 500
export const MAX_KNOWLEDGE_BODY = 100_000
export const KNOWLEDGE_PAGE_CHARS = 6000
export const KNOWLEDGE_INDEX_LIMIT = 40

const CHUNK_CHARS = 1400
const CHUNK_OVERLAP = 160
const SEARCH_RESULT_LIMIT = 4
const EXCERPT_CHARS = 600
const MIN_TERM_LENGTH = 3

export interface KnowledgeDocument {
  id: string
  boardId: string
  title: string
  summary: string
  body: string
  createdBy?: string
  updatedBy?: string
  createdAt: string
  updatedAt: string
}

export interface KnowledgeSummary {
  id: string
  boardId: string
  title: string
  summary: string
  chars: number
  updatedBy?: string
  updatedAt: string
}

export interface KnowledgeInput {
  title: string
  summary?: string
  body: string
}

export interface KnowledgeHit {
  documentId: string
  documentTitle: string
  excerpt: string
  part: number
}

export interface KnowledgePage {
  id: string
  title: string
  summary: string
  part: number
  totalParts: number
  content: string
  nextPart?: number
}

interface KnowledgeRow {
  id: string
  board_id: string
  title: string
  summary: string
  body: string
  created_by: string | null
  updated_by: string | null
  created_at: string
  updated_at: string
}

function toDocument(row: KnowledgeRow): KnowledgeDocument {
  return {
    id: row.id,
    boardId: row.board_id,
    title: row.title,
    summary: row.summary,
    body: row.body,
    createdBy: row.created_by ?? undefined,
    updatedBy: row.updated_by ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toSummary(document: KnowledgeDocument): KnowledgeSummary {
  return {
    id: document.id,
    boardId: document.boardId,
    title: document.title,
    summary: document.summary,
    chars: document.body.length,
    updatedBy: document.updatedBy,
    updatedAt: document.updatedAt,
  }
}

function byTitle(left: KnowledgeDocument, right: KnowledgeDocument): number {
  return left.title.localeCompare(right.title, 'pt-BR', { sensitivity: 'base' })
}

function recordRevision(
  document: KnowledgeDocument,
  action: string,
  actorId: string | undefined,
  at: string,
) {
  database()
    .prepare(
      'INSERT INTO knowledge_revisions (document_id, board_id, action, title, summary, body, actor_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(
      document.id,
      document.boardId,
      action,
      document.title,
      document.summary,
      document.body,
      actorId ?? null,
      at,
    )
}

export function listKnowledgeDocuments(boardId: string): KnowledgeDocument[] {
  const rows = database()
    .prepare('SELECT * FROM knowledge_documents WHERE board_id = ?')
    .all(boardId) as unknown as KnowledgeRow[]
  return rows.map(toDocument).sort(byTitle)
}

export function listKnowledgeSummaries(boardId: string): KnowledgeSummary[] {
  return listKnowledgeDocuments(boardId).map(toSummary)
}

export function getKnowledgeDocument(id: string): KnowledgeDocument | undefined {
  const row = database().prepare('SELECT * FROM knowledge_documents WHERE id = ?').get(id) as
    | KnowledgeRow
    | undefined
  return row ? toDocument(row) : undefined
}

export function createKnowledgeDocument(
  boardId: string,
  input: KnowledgeInput,
  actorId?: string,
  now: Date = new Date(),
): KnowledgeDocument {
  const at = now.toISOString()
  const id = randomUUID()
  return database().transaction(() => {
    database()
      .prepare(
        'INSERT INTO knowledge_documents (id, board_id, title, summary, body, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        boardId,
        input.title.trim(),
        (input.summary ?? '').trim(),
        input.body,
        actorId ?? null,
        actorId ?? null,
        at,
        at,
      )
    const document = getKnowledgeDocument(id) as KnowledgeDocument
    recordRevision(document, 'created', actorId, at)
    return document
  })
}

export function updateKnowledgeDocument(
  id: string,
  input: KnowledgeInput,
  actorId?: string,
  now: Date = new Date(),
): KnowledgeDocument | undefined {
  const at = now.toISOString()
  return database().transaction(() => {
    const changed = database()
      .prepare(
        'UPDATE knowledge_documents SET title = ?, summary = ?, body = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      )
      .run(input.title.trim(), (input.summary ?? '').trim(), input.body, actorId ?? null, at, id)
    if (changed.changes === 0) return undefined
    const document = getKnowledgeDocument(id) as KnowledgeDocument
    recordRevision(document, 'updated', actorId, at)
    return document
  })
}

export function deleteKnowledgeDocument(id: string, actorId?: string, now: Date = new Date()): boolean {
  return database().transaction(() => {
    const document = getKnowledgeDocument(id)
    if (!document) return false
    recordRevision(document, 'deleted', actorId, now.toISOString())
    database().prepare('DELETE FROM knowledge_documents WHERE id = ?').run(id)
    return true
  })
}

const STOPWORDS = new Set([
  'que',
  'com',
  'para',
  'por',
  'uma',
  'umas',
  'uns',
  'dos',
  'das',
  'nos',
  'nas',
  'aos',
  'como',
  'mais',
  'mas',
  'sem',
  'sobre',
  'entre',
  'quando',
  'onde',
  'qual',
  'quais',
  'esse',
  'essa',
  'este',
  'esta',
  'isso',
  'isto',
  'ele',
  'ela',
  'eles',
  'elas',
  'seu',
  'sua',
  'seus',
  'suas',
  'tem',
  'ter',
  'ser',
  'sao',
  'foi',
  'pelo',
  'pela',
  'pelos',
  'pelas',
  'nao',
  'sim',
  'the',
  'and',
  'for',
  'with',
  'from',
  'what',
  'how',
  'does',
  'are',
  'was',
  'this',
  'that',
])

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
}

function stem(word: string): string {
  let result = word
  if (result.length > 4 && result.endsWith('s')) result = result.slice(0, -1)
  if (result.length > 4 && /[aeo]$/.test(result)) result = result.slice(0, -1)
  return result
}

function words(text: string): string[] {
  return fold(text)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= MIN_TERM_LENGTH && !STOPWORDS.has(word))
}

export function searchTerms(query: string): string[] {
  return [...new Set(words(query).map(stem))]
}

function chunksOf(body: string): string[] {
  const text = body.trim()
  if (text.length <= CHUNK_CHARS) return [text]
  const chunks: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + CHUNK_CHARS, text.length)
    if (end < text.length) {
      const breakAt = text.lastIndexOf('\n', end)
      if (breakAt > start + CHUNK_CHARS / 2) end = breakAt
    }
    chunks.push(text.slice(start, end).trim())
    if (end >= text.length) break
    start = Math.max(end - CHUNK_OVERLAP, start + 1)
  }
  return chunks.filter(Boolean)
}

function excerptOf(chunk: string, terms: string[]): string {
  if (chunk.length <= EXCERPT_CHARS) return chunk
  const folded = fold(chunk)
  const first = terms
    .map((term) => folded.indexOf(term))
    .filter((index) => index >= 0)
    .sort((left, right) => left - right)[0]
  const start = Math.max(0, Math.min((first ?? 0) - 120, chunk.length - EXCERPT_CHARS))
  const slice = chunk.slice(start, start + EXCERPT_CHARS).trim()
  return `${start > 0 ? '…' : ''}${slice}${start + EXCERPT_CHARS < chunk.length ? '…' : ''}`
}

function pageOf(chunkStart: number): number {
  return Math.floor(chunkStart / KNOWLEDGE_PAGE_CHARS) + 1
}

export function searchKnowledge(boardId: string, query: string): KnowledgeHit[] {
  const terms = searchTerms(query)
  if (terms.length === 0) return []
  const needed = Math.ceil(terms.length / 2)
  const scored: (KnowledgeHit & { score: number })[] = []
  for (const document of listKnowledgeDocuments(boardId)) {
    const titleStems = words(`${document.title} ${document.summary}`).map(stem)
    const body = document.body.trim()
    let offset = 0
    for (const chunk of chunksOf(body)) {
      const chunkStart = Math.max(0, body.indexOf(chunk.slice(0, 40), offset))
      offset = chunkStart
      const stems = [...titleStems, ...words(chunk).map(stem)]
      const counts = new Map<string, number>()
      for (const value of stems) counts.set(value, (counts.get(value) ?? 0) + 1)
      const matched = terms.filter((term) => counts.has(term))
      if (matched.length < needed) continue
      const base = matched.reduce((sum, term) => sum + 1 + Math.log1p(counts.get(term) ?? 0), 0)
      const score = matched.length === terms.length ? base * 1.5 : base
      scored.push({
        documentId: document.id,
        documentTitle: document.title,
        excerpt: excerptOf(chunk, terms),
        part: pageOf(chunkStart),
        score,
      })
    }
  }
  return scored
    .sort((left, right) => right.score - left.score)
    .slice(0, SEARCH_RESULT_LIMIT)
    .map(({ score: _score, ...hit }) => hit)
}

export function readKnowledgePage(document: KnowledgeDocument, part = 1): KnowledgePage | undefined {
  const totalParts = Math.max(1, Math.ceil(document.body.length / KNOWLEDGE_PAGE_CHARS))
  if (!Number.isInteger(part) || part < 1 || part > totalParts) return undefined
  const content = document.body.slice((part - 1) * KNOWLEDGE_PAGE_CHARS, part * KNOWLEDGE_PAGE_CHARS)
  return {
    id: document.id,
    title: document.title,
    summary: document.summary,
    part,
    totalParts,
    content,
    ...(part < totalParts ? { nextPart: part + 1 } : {}),
  }
}

export function knowledgeIndex(boardId: string): string[] {
  return listKnowledgeDocuments(boardId)
    .slice(0, KNOWLEDGE_INDEX_LIMIT)
    .map(
      (document) => `- [${document.id}] ${document.title}${document.summary ? `: ${document.summary}` : ''}`,
    )
}
