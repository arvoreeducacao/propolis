import { beforeEach, describe, expect, it } from 'vitest'
import { database } from '../db/database.js'
import { openTestDatabase } from '../db/test-database.js'
import { readKnowledgeDocumentTool, searchKnowledgeTool, ToolError } from '../mcp/tools.js'
import { createBoard } from './boards.js'
import {
  createKnowledgeDocument,
  deleteKnowledgeDocument,
  getKnowledgeDocument,
  KNOWLEDGE_PAGE_CHARS,
  knowledgeIndex,
  listKnowledgeSummaries,
  readKnowledgePage,
  searchKnowledge,
  updateKnowledgeDocument,
} from './knowledge.js'

const boardToken = {
  id: 't1',
  name: 'content agent',
  boardId: 'conteudo',
  createdAt: new Date(0).toISOString(),
}
const otherToken = { id: 't2', name: 'tech agent', boardId: 'tech', createdAt: new Date(0).toISOString() }

describe('knowledge base', () => {
  beforeEach(() => {
    openTestDatabase()
    createBoard({ id: 'conteudo', name: 'Conteúdo', prefix: 'CONT-' })
    createBoard({ id: 'tech', name: 'Tech', prefix: 'REQ-' })
  })

  it('keeps documents per board, sorted by title, with who changed them', () => {
    const second = createKnowledgeDocument(
      'conteudo',
      { title: 'Regras comerciais', body: 'A Ática não é parceira.' },
      'slack:U1',
    )
    createKnowledgeDocument('conteudo', { title: 'Alinhamentos', summary: 'FAQ', body: 'Texto' }, 'slack:U2')
    createKnowledgeDocument('tech', { title: 'Outro quadro', body: 'Nada' })
    expect(listKnowledgeSummaries('conteudo').map((item) => item.title)).toEqual([
      'Alinhamentos',
      'Regras comerciais',
    ])
    const updated = updateKnowledgeDocument(
      second.id,
      { title: 'Regras comerciais', summary: 'Editoras', body: 'A Ática não é parceira da Árvore.' },
      'slack:U3',
    )
    expect(updated?.updatedBy).toBe('slack:U3')
    expect(updated?.createdBy).toBe('slack:U1')
    expect(deleteKnowledgeDocument(second.id, 'slack:U3')).toBe(true)
    expect(getKnowledgeDocument(second.id)).toBeUndefined()
    const revisions = database()
      .prepare('SELECT action, actor_id FROM knowledge_revisions WHERE document_id = ? ORDER BY id')
      .all(second.id)
    expect(revisions).toEqual([
      { action: 'created', actor_id: 'slack:U1' },
      { action: 'updated', actor_id: 'slack:U3' },
      { action: 'deleted', actor_id: 'slack:U3' },
    ])
  })

  it('finds documents by the main words, ignoring accents and plurals', () => {
    const rules = createKnowledgeDocument('conteudo', {
      title: 'Regras comerciais das editoras',
      body: 'Ática: não temos acervo da Ática.\n\nCompanhia das Letras: cada empréstimo tem custo.',
    })
    createKnowledgeDocument('conteudo', {
      title: 'Retirada de livro',
      body: 'Use a ferramenta de gestão de acervo.',
    })
    const hits = searchKnowledge('conteudo', 'custo por emprestimo da companhia das letras')
    expect(hits[0]?.documentId).toBe(rules.id)
    expect(hits[0]?.excerpt).toContain('empréstimo')
    expect(searchKnowledge('conteudo', 'atica')[0]?.documentId).toBe(rules.id)
    expect(searchKnowledge('conteudo', 'xyzzy')).toEqual([])
    expect(searchKnowledge('tech', 'atica')).toEqual([])
  })

  it('reads a long document in pages and lists an index for the agent', () => {
    const body = `${'a'.repeat(KNOWLEDGE_PAGE_CHARS)}b`
    const document = createKnowledgeDocument('conteudo', { title: 'Longo', summary: 'Resumo', body })
    expect(readKnowledgePage(document, 1)?.nextPart).toBe(2)
    expect(readKnowledgePage(document, 2)?.content).toBe('b')
    expect(readKnowledgePage(document, 3)).toBeUndefined()
    expect(knowledgeIndex('conteudo')).toEqual([`- [${document.id}] Longo: Resumo`])
  })

  it('serves the agent only the knowledge of the board its token belongs to', () => {
    const document = createKnowledgeDocument('conteudo', {
      title: 'Bookwire',
      body: 'A Bookwire recusou Quando.',
    })
    expect(searchKnowledgeTool(boardToken, { query: 'bookwire recusou' })).toMatchObject({ found: true })
    expect(readKnowledgeDocumentTool(boardToken, { document_id: document.id })).toMatchObject({
      found: true,
      documentId: document.id,
      totalParts: 1,
    })
    expect(() => readKnowledgeDocumentTool(otherToken, { document_id: document.id })).toThrow(ToolError)
    expect(() => searchKnowledgeTool(otherToken, { query: 'bookwire', board: 'conteudo' })).toThrow(ToolError)
    expect(searchKnowledgeTool(otherToken, { query: 'bookwire' })).toMatchObject({ found: false })
  })
})
