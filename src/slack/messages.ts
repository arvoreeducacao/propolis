import type { Resolution } from '../domain/types.js'

export interface Messages {
  untitled: string
  emailFrom(sender: string): string
  requestCreated(id: string, url: string): string
  requestClosed(resolution: Resolution | undefined, actorName: string | undefined): string
  directMessagesDisabled: string
  attachmentLine(name: string, url: string): string
  attachmentUnavailable(name: string, detail: string): string
  directMessageRoot(slackUserId: string, quotedText: string): string
  directMessageMoved(id: string, channelId: string, threadUrl: string | undefined): string
  attachmentsForwarded: string
  attachmentsOnly: string
  form: FormMessages
  card: CardMessages
  approval: ApprovalMessages
}

export interface ApprovalMessages {
  heading(requestId: string): string
  approve: string
  decline: string
  confirmTitle: string
  confirmText: string
  confirmApprove: string
  confirmCancel: string
  open: string
  approvedByYou(time: string): string
  declinedByYou(time: string): string
  alreadyDecided: string
  onlyApprover(name: string): string
  closed(requestId: string): string
  notFound: string
}

export interface CardMessages {
  requester: string
  type: string
  open: string
  replyHint: string
  imagesInThread: string
}

export interface FormMessages {
  modalTitle: string
  submit: string
  close: string
  board: string
  title: string
  type: string
  description: string
  choose: string
  required: string
  noBoards: string
  boardGone: string
  fromMessage(url: string): string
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
  emailFrom: (sender) => `Sent by e-mail by ${sender}. The sender does not see this thread.`,
  requestCreated: (id, url) => `Request ${id} created. Follow it here: <${url}|${id}>`,
  requestClosed: (resolution, actorName) =>
    `This request was ${resolutionEn[resolution ?? 'resolved']}${actorName ? ` by ${actorName}` : ''}.`,
  directMessagesDisabled: 'No board accepts direct messages yet. Post in a board channel instead.',
  attachmentLine: (name, url) => `<${url}|${name}>`,
  attachmentUnavailable: (name, detail) => `${name} (${detail}): Slack did not give the file to Propolis`,
  directMessageRoot: (slackUserId, quotedText) =>
    `:inbox_tray: Request from <@${slackUserId}>:\n${quotedText}`,
  directMessageMoved: (id, channelId, threadUrl) =>
    `I opened your request ${id} in <#${channelId}> so the team can follow it. Let's continue in the thread${threadUrl ? `: <${threadUrl}|open the thread>` : ' there.'}`,
  attachmentsForwarded: 'Attachments sent by direct message',
  attachmentsOnly: '(attachments only)',
  form: {
    modalTitle: 'New request',
    submit: 'Open request',
    close: 'Cancel',
    board: 'Board',
    title: 'Title',
    type: 'Type',
    description: 'Description',
    choose: 'Choose',
    required: 'Fill in this field.',
    noBoards: 'No board takes requests from the form yet. Turn on Form in the board settings.',
    boardGone: 'This board no longer takes requests from the form.',
    fromMessage: (url) => `From this Slack message: ${url}`,
  },
  card: {
    requester: 'Requested by',
    type: 'Type',
    open: 'Open in Propolis',
    replyHint: 'Reply in this thread to comment on the request.',
    imagesInThread: 'Images attached to the request',
  },
  approval: {
    heading: (requestId) => `${requestId} needs your approval`,
    approve: 'Approve',
    decline: 'Decline',
    confirmTitle: 'Approve?',
    confirmText: 'The agent goes ahead with what this card describes as soon as you approve.',
    confirmApprove: 'Approve',
    confirmCancel: 'Cancel',
    open: 'Open the request',
    approvedByYou: (time) => `:white_check_mark: Approved by you at ${time}`,
    declinedByYou: (time) => `:no_entry_sign: Declined by you at ${time}`,
    alreadyDecided: 'This approval was already decided.',
    onlyApprover: (name) => `Only ${name} can decide this approval.`,
    closed: (requestId) => `${requestId} is already closed.`,
    notFound: 'This approval no longer exists.',
  },
}

const portuguese: Messages = {
  untitled: 'Pedido sem título',
  emailFrom: (sender) => `Chegou por e-mail de ${sender}. Quem mandou não vê esta conversa.`,
  requestCreated: (id, url) => `Pedido ${id} criado. Acompanhe aqui: <${url}|${id}>`,
  requestClosed: (resolution, actorName) =>
    `Este pedido foi ${resolutionPt[resolution ?? 'resolved']}${actorName ? ` por ${actorName}` : ''}.`,
  directMessagesDisabled: 'Nenhum quadro aceita mensagens diretas ainda. Escreva no canal de um quadro.',
  attachmentLine: (name, url) => `<${url}|${name}>`,
  attachmentUnavailable: (name, detail) => `${name} (${detail}): o Slack não entregou o arquivo ao Própolis`,
  directMessageRoot: (slackUserId, quotedText) => `:inbox_tray: Pedido de <@${slackUserId}>:\n${quotedText}`,
  directMessageMoved: (id, channelId, threadUrl) =>
    `Abri seu pedido ${id} no <#${channelId}> para o time acompanhar. Seguimos pela thread${threadUrl ? `: <${threadUrl}|abrir a thread>` : ' de lá.'}`,
  attachmentsForwarded: 'Anexos enviados na mensagem direta',
  attachmentsOnly: '(só anexos)',
  form: {
    modalTitle: 'Novo pedido',
    submit: 'Abrir pedido',
    close: 'Cancelar',
    board: 'Quadro',
    title: 'Título',
    type: 'Tipo',
    description: 'Descrição',
    choose: 'Escolha',
    required: 'Preencha este campo.',
    noBoards:
      'Nenhum quadro aceita pedido por formulário ainda. Ligue Formulário nas configurações do quadro.',
    boardGone: 'Este quadro não aceita mais pedido por formulário.',
    fromMessage: (url) => `Veio desta mensagem do Slack: ${url}`,
  },
  card: {
    requester: 'Pedido por',
    type: 'Tipo',
    open: 'Abrir no Própolis',
    replyHint: 'Responda nesta thread para comentar no pedido.',
    imagesInThread: 'Imagens anexadas ao pedido',
  },
  approval: {
    heading: (requestId) => `${requestId} precisa da sua aprovação`,
    approve: 'Aprovar',
    decline: 'Recusar',
    confirmTitle: 'Aprovar?',
    confirmText: 'O agente segue com o que este cartão descreve assim que você aprovar.',
    confirmApprove: 'Aprovar',
    confirmCancel: 'Cancelar',
    open: 'Abrir o pedido',
    approvedByYou: (time) => `:white_check_mark: Aprovado por você às ${time}`,
    declinedByYou: (time) => `:no_entry_sign: Recusado por você às ${time}`,
    alreadyDecided: 'Esta aprovação já foi decidida.',
    onlyApprover: (name) => `Só ${name} pode decidir esta aprovação.`,
    closed: (requestId) => `${requestId} já está encerrado.`,
    notFound: 'Esta aprovação não existe mais.',
  },
}

export function messagesFor(locale: string | undefined): Messages {
  const normalized = (locale ?? '').toLowerCase().replace('_', '-')
  return normalized.startsWith('pt') ? portuguese : english
}
