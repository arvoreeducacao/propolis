import type { Resolution } from '../domain/types.js'

export interface Messages {
  untitled: string
  requestCreated(id: string, url: string): string
  requestClosed(resolution: Resolution | undefined, actorName: string | undefined): string
  directMessagesDisabled: string
  attachmentLine(name: string, url: string): string
  directMessageRoot(slackUserId: string, quotedText: string): string
  directMessageMoved(id: string, channelId: string, threadUrl: string | undefined): string
  attachmentsForwarded: string
  attachmentsOnly: string
}

const resolutionEn: Record<Resolution, string> = {
  resolved: 'resolved',
  canceled: 'canceled',
  duplicate: 'closed as a duplicate',
  unanswered: 'closed because nobody answered',
}

const resolutionPt: Record<Resolution, string> = {
  resolved: 'resolvido',
  canceled: 'cancelado',
  duplicate: 'encerrado como duplicado',
  unanswered: 'encerrado por falta de resposta',
}

const english: Messages = {
  untitled: 'Untitled request',
  requestCreated: (id, url) => `Request ${id} created. Follow it here: <${url}|${id}>`,
  requestClosed: (resolution, actorName) =>
    `This request was ${resolutionEn[resolution ?? 'resolved']}${actorName ? ` by ${actorName}` : ''}.`,
  directMessagesDisabled: 'No board accepts direct messages yet. Post in a board channel instead.',
  attachmentLine: (name, url) => `<${url}|${name}>`,
  directMessageRoot: (slackUserId, quotedText) =>
    `:inbox_tray: Request from <@${slackUserId}>:\n${quotedText}`,
  directMessageMoved: (id, channelId, threadUrl) =>
    `I opened your request ${id} in <#${channelId}> so the team can follow it. Let's continue in the thread${threadUrl ? `: <${threadUrl}|open the thread>` : ' there.'}`,
  attachmentsForwarded: 'Attachments sent by direct message',
  attachmentsOnly: '(attachments only)',
}

const portuguese: Messages = {
  untitled: 'Pedido sem título',
  requestCreated: (id, url) => `Pedido ${id} criado. Acompanhe aqui: <${url}|${id}>`,
  requestClosed: (resolution, actorName) =>
    `Este pedido foi ${resolutionPt[resolution ?? 'resolved']}${actorName ? ` por ${actorName}` : ''}.`,
  directMessagesDisabled: 'Nenhum quadro aceita mensagens diretas ainda. Escreva no canal de um quadro.',
  attachmentLine: (name, url) => `<${url}|${name}>`,
  directMessageRoot: (slackUserId, quotedText) => `:inbox_tray: Pedido de <@${slackUserId}>:\n${quotedText}`,
  directMessageMoved: (id, channelId, threadUrl) =>
    `Abri seu pedido ${id} no <#${channelId}> para o time acompanhar. Seguimos pela thread${threadUrl ? `: <${threadUrl}|abrir a thread>` : ' de lá.'}`,
  attachmentsForwarded: 'Anexos enviados na mensagem direta',
  attachmentsOnly: '(só anexos)',
}

export function messagesFor(locale: string | undefined): Messages {
  const normalized = (locale ?? '').toLowerCase().replace('_', '-')
  return normalized.startsWith('pt') ? portuguese : english
}
