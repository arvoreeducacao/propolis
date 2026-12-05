export type Locale = 'en' | 'pt-BR'

interface Messages {
  nudge(count: number, days: number, lines: string[]): string
  replyNotice(requestId: string, title: string, text: string): string
  autoCloseWarning(): string
  autoCloseNote(days: number): string
  autoCloseReason(days: number): string
  stillNeeded(): string
  nudgeLine(requestId: string, title: string, stage: string, idleDays: number): string
  noticeRecord(text: string): string
}

const en: Messages = {
  nudge: (count, days, lines) =>
    `You have ${count} open ${count === 1 ? 'request' : 'requests'} with no movement for ${days}+ days:\n${lines.join('\n')}`,
  nudgeLine: (requestId, title, stage, idleDays) => `- ${requestId} ${title} (${stage}, ${idleDays}d idle)`,
  replyNotice: (requestId, title, text) => `The requester replied on ${requestId} "${title}":\n${text}`,
  autoCloseWarning: () =>
    'We have not heard back yet. If there is no reply by tomorrow, this request will be closed automatically.',
  autoCloseNote: (days) =>
    `Closed automatically after ${days} business days without a reply. If you still need this, open a new request.`,
  autoCloseReason: (days) => `No reply from the requester in ${days} business days`,
  stillNeeded: () => 'Is this request still needed? Reply here to keep it open.',
  noticeRecord: (text) => `Automatic message sent to the thread: ${text}`,
}

const ptBR: Messages = {
  nudge: (count, days, lines) =>
    `Você tem ${count} ${count === 1 ? 'pedido aberto parado' : 'pedidos abertos parados'} há ${days}+ dias:\n${lines.join('\n')}`,
  nudgeLine: (requestId, title, stage, idleDays) => `- ${requestId} ${title} (${stage}, ${idleDays}d parado)`,
  replyNotice: (requestId, title, text) => `Quem pediu respondeu em ${requestId} "${title}":\n${text}`,
  autoCloseWarning: () =>
    'Ainda não recebemos resposta. Se não houver retorno até amanhã, este pedido será encerrado automaticamente.',
  autoCloseNote: (days) =>
    `Encerrado automaticamente após ${days} dias úteis sem resposta. Se ainda precisar, abra um novo pedido.`,
  autoCloseReason: (days) => `Sem resposta de quem pediu em ${days} dias úteis`,
  stillNeeded: () => 'Este pedido ainda é necessário? Responda aqui para mantê-lo aberto.',
  noticeRecord: (text) => `Mensagem automática enviada na conversa: ${text}`,
}

export function currentLocale(): Locale {
  return process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en'
}

export function messages(locale: Locale = currentLocale()): Messages {
  return locale === 'pt-BR' ? ptBR : en
}
