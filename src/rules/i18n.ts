export type Locale = 'en' | 'pt-BR'

interface Messages {
  nudge(count: number, days: number): string
  escalation(count: number, days: number): string
  resolveButton: string
  passButton: string
  actionResult(
    result: 'resolved' | 'passed' | 'not_allowed' | 'closed' | 'nobody',
    requestId: string,
    ownerName?: string,
  ): string
  replyNotice(requestId: string, title: string, text: string): string
  autoCloseWarning(): string
  autoCloseNote(days: number): string
  autoCloseReason(days: number): string
  stillNeeded(): string
  nudgeLine(requestId: string, title: string, stage: string, idleDays: number): string
  noticeRecord(text: string): string
  intakeOpened(name: string): string
  requestCreated(id: string, url: string): string
}

const en: Messages = {
  nudge: (count, days) =>
    `You have ${count} open ${count === 1 ? 'request' : 'requests'} with no movement for ${days}+ days:`,
  escalation: (count, days) =>
    `${count} ${count === 1 ? 'request has' : 'requests have'} had no movement for ${days}+ days:`,
  resolveButton: 'Resolve',
  passButton: 'Pass',
  actionResult: (result, requestId, ownerName) =>
    ({
      resolved: `${requestId} resolved.`,
      passed: `${requestId} passed to ${ownerName ?? 'the next person'}.`,
      not_allowed: `Only the owner of ${requestId} or an operator can do that.`,
      closed: `${requestId} is already closed.`,
      nobody: `Nobody else in the rotation can take ${requestId} now.`,
    })[result],
  nudgeLine: (requestId, title, stage, idleDays) => `- ${requestId} ${title} (${stage}, ${idleDays}d idle)`,
  replyNotice: (requestId, title, text) => `The requester replied on ${requestId} "${title}":\n${text}`,
  autoCloseWarning: () =>
    'We have not heard back yet. If there is no reply by tomorrow, this request will be closed automatically.',
  autoCloseNote: (days) =>
    `Closed automatically after ${days} business days without a reply. If you still need this, open a new request.`,
  autoCloseReason: (days) => `No reply from the requester in ${days} business days`,
  stillNeeded: () => 'Is this request still needed? Reply here to keep it open.',
  noticeRecord: (text) => `Automatic message sent to the thread: ${text}`,
  intakeOpened: (name) => `:memo: Request opened by *${name}*`,
  requestCreated: (id, url) => `Request ${id} created. Follow it here: <${url}|${id}>`,
}

const ptBR: Messages = {
  nudge: (count, days) =>
    `Você tem ${count} ${count === 1 ? 'pedido aberto parado' : 'pedidos abertos parados'} há ${days}+ dias:`,
  escalation: (count, days) =>
    `${count} ${count === 1 ? 'pedido está parado' : 'pedidos estão parados'} há ${days}+ dias:`,
  resolveButton: 'Resolver',
  passButton: 'Passar',
  actionResult: (result, requestId, ownerName) =>
    ({
      resolved: `${requestId} resolvido.`,
      passed: `${requestId} passou para ${ownerName ?? 'a próxima pessoa'}.`,
      not_allowed: `Só quem cuida de ${requestId} ou um operador pode fazer isso.`,
      closed: `${requestId} já está encerrado.`,
      nobody: `Ninguém mais do rodízio pode pegar ${requestId} agora.`,
    })[result],
  nudgeLine: (requestId, title, stage, idleDays) => `- ${requestId} ${title} (${stage}, ${idleDays}d parado)`,
  replyNotice: (requestId, title, text) => `Quem pediu respondeu em ${requestId} "${title}":\n${text}`,
  autoCloseWarning: () =>
    'Ainda não recebemos resposta. Se não houver retorno até amanhã, este pedido será encerrado automaticamente.',
  autoCloseNote: (days) =>
    `Encerrado automaticamente após ${days} dias úteis sem resposta. Se ainda precisar, abra um novo pedido.`,
  autoCloseReason: (days) => `Sem resposta de quem pediu em ${days} dias úteis`,
  stillNeeded: () => 'Este pedido ainda é necessário? Responda aqui para mantê-lo aberto.',
  noticeRecord: (text) => `Mensagem automática enviada na conversa: ${text}`,
  intakeOpened: (name) => `:memo: Pedido aberto por *${name}*`,
  requestCreated: (id, url) => `Pedido ${id} criado. Acompanhe aqui: <${url}|${id}>`,
}

export function currentLocale(): Locale {
  return process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en'
}

export function messages(locale: Locale = currentLocale()): Messages {
  return locale === 'pt-BR' ? ptBR : en
}
