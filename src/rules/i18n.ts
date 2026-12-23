export type Locale = 'en' | 'pt-BR'

export type PhoneNews = 'assigned' | 'answered' | 'waiting' | 'closed'

export interface PhoneText {
  title: string
  body: string
}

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
  privateReplyNotice(requestId: string, person: string, url: string): string
  answerNotice(requestId: string, url: string): string
  closedNotice(requestId: string, url: string, resolved: boolean): string
  phoneNotice(news: PhoneNews, requestId: string): PhoneText
  phoneSummary(count: number): PhoneText
  autoCloseWarning(): string
  autoCloseNote(days: number): string
  autoCloseReason(days: number): string
  autoCloseNoteReopens(days: number): string
  reopenReason(): string
  validatedCloseWarning(): string
  validatedCloseNote(days: number): string
  validatedCloseReason(days: number): string
  stillNeeded(): string
  nudgeLine(requestId: string, title: string, stage: string, idleDays: number): string
  noticeRecord(text: string): string
  reminderRecord(name: string, date: string): string
  intakeOpened(name: string): string
  requestCreated(id: string, url: string): string
  links(boardUrl: string, threadUrl: string | undefined): string
  assignedToYou(input: {
    id: string
    title: string
    requester?: string
    brief?: string
    links: string
  }): string
  handoffToOwner(input: { id: string; title: string; diagnosis: string; links: string }): string
  handoffDigest(count: number): string
  handoffDigestLine(input: { id: string; title: string; url: string }): string
  handoffDigestMore(count: number): string
  agentFailed(input: { id: string; title: string; agent: string; reason: string; links: string }): string
  agentLimitReached(agent: string): string
  agentLimitRequester: string
  agentLimitResumed(agent: string): string
  triageSkipped(agent: string, reason: string): string
  agentWorking: string
  agentStopped(agent: string, stoppedBy: string | undefined, confirmed: boolean): string
  groupWaiting(mention: string, days: number): string
  groupOwnerAway(mention: string, owner: string, until: string): string
  shortDate(day: string, month: string, year: string): string
}

function lines(...parts: (string | undefined | false)[]): string {
  return parts.filter((part): part is string => typeof part === 'string' && part.length > 0).join('\n')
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
  answerNotice: (requestId, url) =>
    `There is an answer to your request ${requestId}. <${url}|Open the request>`,
  closedNotice: (requestId, url, resolved) =>
    `Your request ${requestId} was ${resolved ? 'completed' : 'closed'}. <${url}|Open the request>`,
  phoneNotice: (news, requestId) =>
    ({
      assigned: { title: `Request ${requestId} is yours`, body: 'It was assigned to you.' },
      answered: { title: `Request ${requestId} has an answer`, body: 'Open it to read the answer.' },
      waiting: { title: `Request ${requestId} waits for you`, body: 'The team needs your answer to go on.' },
      closed: { title: `Request ${requestId} was closed`, body: 'Open it to see how it ended.' },
    })[news],
  phoneSummary: (count) => ({
    title: `${count} requests have news for you`,
    body: 'Open the list to see them.',
  }),
  replyNotice: (requestId, title, text) => `The requester replied on ${requestId} "${title}":\n${text}`,
  privateReplyNotice: (requestId, person, url) =>
    `${person} replied on ${requestId}. <${url}|Open the request>`,
  autoCloseWarning: () =>
    'We have not heard back yet. If there is no reply by tomorrow, this request will be closed automatically.',
  autoCloseNote: (days) =>
    `Closed automatically after ${days} business days without a reply. If you still need this, open a new request.`,
  autoCloseReason: (days) => `No reply from the requester in ${days} business days`,
  autoCloseNoteReopens: (days) =>
    `Closed automatically after ${days} business days without a reply. If you still need this, reply here and the request opens again.`,
  reopenReason: () => 'The requester replied after the request closed without an answer',
  validatedCloseWarning: () =>
    'We have not heard back about the fix. If there is no reply by tomorrow, this request will be closed as resolved.',
  validatedCloseNote: (days) =>
    `Closed as resolved: the fix has been live for ${days} business days with no report of a problem. If something is still wrong, reply here.`,
  validatedCloseReason: (days) => `Fix live for ${days} business days with no reply from the requester`,
  stillNeeded: () => 'Is this request still needed? Reply here to keep it open.',
  groupWaiting: (mention, days) =>
    `${mention} this request has waited ${days === 1 ? '1 business day' : `${days} business days`} for the team with no answer. Can someone take it?`,
  groupOwnerAway: (mention, owner, until) =>
    `${mention} ${owner} owns this subject and is away until ${until}. Can someone take it?`,
  shortDate: (day, month, year) => `${year}-${month}-${day}`,
  noticeRecord: (text) => `Automatic message sent to the thread: ${text}`,
  reminderRecord: (name, date) => `Reminder for the agent: ${name} (${date})`,
  intakeOpened: (name) => `:memo: Request opened by *${name}*`,
  requestCreated: (id, url) => `Request ${id} created. Follow it here: <${url}|${id}>`,
  links: (boardUrl, threadUrl) =>
    [`<${boardUrl}|Open on the board>`, threadUrl && `<${threadUrl}|Open the thread>`]
      .filter(Boolean)
      .join(' · '),
  assignedToYou: ({ id, title, requester, brief, links }) =>
    lines(`You have ${id}: *${title}*`, requester && `Requested by ${requester}`, brief, links),
  handoffToOwner: ({ id, title, diagnosis, links }) =>
    lines(
      `${id} was handed off to engineering and it is with you: *${title}*`,
      diagnosis && `Diagnosis: ${diagnosis}`,
      links,
    ),
  handoffDigest: (count) =>
    count === 1 ? '1 request is waiting for you:' : `${count} requests are waiting for you:`,
  handoffDigestLine: ({ id, title, url }) => `• <${url}|${id}> ${title}`,
  handoffDigestMore: (count) => `And ${count} more on the board.`,
  agentFailed: ({ id, title, agent, reason, links }) =>
    lines(
      `:warning: ${agent || 'The agent'} could not answer ${id}: *${title}*`,
      `Reason: ${reason}`,
      'Someone needs to look at it.',
      links,
    ),
  agentLimitReached: (agent) =>
    `${agent || 'The agent'} reached the AI spending limit of today. It continues this request on the next working day.`,
  agentLimitRequester:
    'I got your message. I cannot answer any more today, and I come back to this request on the next working day. If it is urgent, call someone from the team in this conversation.',
  agentLimitResumed: (agent) =>
    `${agent || 'The agent'} is back after the daily spending limit and continues this request.`,
  triageSkipped: (agent, reason) => `${agent || 'The agent'} was not woken for this message: ${reason}`,
  agentWorking: 'reading the request…',
  agentStopped: (agent, stoppedBy, confirmed) =>
    confirmed
      ? `${stoppedBy ?? 'Someone'} stopped ${agent || 'the agent'} in Slack. This answer will not come.`
      : `${stoppedBy ?? 'Someone'} asked ${agent || 'the agent'} to stop in Slack, but the agent did not confirm. The answer may still come.`,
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
  answerNotice: (requestId, url) => `Seu pedido ${requestId} tem resposta. <${url}|Abrir o pedido>`,
  closedNotice: (requestId, url, resolved) =>
    `Seu pedido ${requestId} foi ${resolved ? 'concluído' : 'encerrado'}. <${url}|Abrir o pedido>`,
  phoneNotice: (news, requestId) =>
    ({
      assigned: { title: `O pedido ${requestId} está com você`, body: 'Ele foi atribuído a você.' },
      answered: { title: `O pedido ${requestId} tem resposta`, body: 'Abra para ler a resposta.' },
      waiting: {
        title: `O pedido ${requestId} espera você`,
        body: 'A equipe precisa da sua resposta para continuar.',
      },
      closed: { title: `O pedido ${requestId} foi encerrado`, body: 'Abra para ver como terminou.' },
    })[news],
  phoneSummary: (count) => ({
    title: `${count} pedidos têm novidades para você`,
    body: 'Abra a lista para ver quais são.',
  }),
  replyNotice: (requestId, title, text) => `Quem pediu respondeu em ${requestId} "${title}":\n${text}`,
  privateReplyNotice: (requestId, person, url) =>
    `${person} respondeu em ${requestId}. <${url}|Abrir o pedido>`,
  autoCloseWarning: () =>
    'Ainda não recebemos resposta. Se não houver retorno até amanhã, este pedido será encerrado automaticamente.',
  autoCloseNote: (days) =>
    `Encerrado automaticamente após ${days} dias úteis sem resposta. Se ainda precisar, abra um novo pedido.`,
  autoCloseReason: (days) => `Sem resposta de quem pediu em ${days} dias úteis`,
  autoCloseNoteReopens: (days) =>
    `Encerrado automaticamente após ${days} dias úteis sem resposta. Se ainda precisar, responda aqui e o pedido volta a abrir.`,
  reopenReason: () => 'Quem pediu respondeu depois que o pedido fechou sem resposta',
  validatedCloseWarning: () =>
    'Ainda não tivemos retorno sobre a correção. Se não houver resposta até amanhã, este pedido será encerrado como resolvido.',
  validatedCloseNote: (days) =>
    `Encerrado como resolvido: a correção está no ar há ${days} dias úteis sem aviso de problema. Se algo ainda estiver errado, responda aqui.`,
  validatedCloseReason: (days) => `Correção no ar há ${days} dias úteis sem retorno de quem pediu`,
  stillNeeded: () => 'Este pedido ainda é necessário? Responda aqui para mantê-lo aberto.',
  groupWaiting: (mention, days) =>
    `${mention} este pedido espera o time há ${days === 1 ? '1 dia útil' : `${days} dias úteis`} sem resposta. Alguém pode assumir?`,
  groupOwnerAway: (mention, owner, until) =>
    `${mention} ${owner} cuida deste assunto e está fora até ${until}. Alguém pode assumir?`,
  shortDate: (day, month) => `${day}/${month}`,
  noticeRecord: (text) => `Mensagem automática enviada na conversa: ${text}`,
  reminderRecord: (name, date) => `Lembrete para o agente: ${name} (${date.split('-').reverse().join('/')})`,
  intakeOpened: (name) => `:memo: Pedido aberto por *${name}*`,
  requestCreated: (id, url) => `Pedido ${id} criado. Acompanhe aqui: <${url}|${id}>`,
  links: (boardUrl, threadUrl) =>
    [`<${boardUrl}|Abrir no quadro>`, threadUrl && `<${threadUrl}|Abrir a conversa>`]
      .filter(Boolean)
      .join(' · '),
  assignedToYou: ({ id, title, requester, brief, links }) =>
    lines(`Você ficou com o ${id}: *${title}*`, requester && `Quem pediu: ${requester}`, brief, links),
  handoffToOwner: ({ id, title, diagnosis, links }) =>
    lines(
      `O ${id} foi encaminhado à engenharia e está com você: *${title}*`,
      diagnosis && `Diagnóstico: ${diagnosis}`,
      links,
    ),
  handoffDigest: (count) => (count === 1 ? '1 pedido espera você:' : `${count} pedidos esperam você:`),
  handoffDigestLine: ({ id, title, url }) => `• <${url}|${id}> ${title}`,
  handoffDigestMore: (count) => `E mais ${count} no quadro.`,
  agentFailed: ({ id, title, agent, reason, links }) =>
    lines(
      `:warning: ${agent || 'O agente'} não conseguiu responder o ${id}: *${title}*`,
      `Motivo: ${reason}`,
      'Alguém do time precisa olhar.',
      links,
    ),
  agentLimitReached: (agent) =>
    `${agent || 'O agente'} atingiu o limite de gasto com IA de hoje. Ele continua este pedido no próximo dia útil.`,
  agentLimitRequester:
    'Recebi. Hoje não consigo mais responder e volto a este pedido no próximo dia útil. Se for urgente, chame alguém do time aqui na conversa.',
  agentLimitResumed: (agent) =>
    `${agent || 'O agente'} voltou depois do limite de gasto do dia e continua este pedido.`,
  triageSkipped: (agent, reason) => `${agent || 'O agente'} não foi acordado por esta mensagem: ${reason}`,
  agentWorking: 'lendo o pedido…',
  agentStopped: (agent, stoppedBy, confirmed) =>
    confirmed
      ? `${stoppedBy ?? 'Alguém'} parou ${agent || 'o agente'} no Slack. Esta resposta não vem mais.`
      : `${stoppedBy ?? 'Alguém'} pediu no Slack para ${agent || 'o agente'} parar, mas o agente não confirmou. A resposta ainda pode chegar.`,
}

export function currentLocale(): Locale {
  return process.env.LOCALE === 'pt-BR' ? 'pt-BR' : 'en'
}

export function messages(locale: Locale = currentLocale()): Messages {
  return locale === 'pt-BR' ? ptBR : en
}
