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
  writes: WriteMessages
}

export interface WriteMessages {
  pendingTitle(system: string): string
  pendingFooter(system: string, requesterSlackId: string | undefined, until: string): string
  steps(count: number): string
  confirm: string
  cancel: string
  open: string
  running(by: string, system: string): string
  done(by: string): string
  failed(by: string, system: string, step: number, total: number): string
  answered(system: string, message: string): string
  nothingChanged(system: string): string
  partlyDone(ran: number): string
  cancelled(by: string, system: string): string
  superseded(system: string): string
  expired(system: string): string
  interrupted(system: string): string
  onlyRequester: string
  onlyRequesterOrOperator: string
  notPending: string
  noEmail: string
  writesOff: string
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
  threadHeading(requestId: string): string
  askApprover(mention: string): string
  approvedByYou(time: string): string
  declinedByYou(time: string): string
  approvedBy(mention: string, time: string): string
  declinedBy(mention: string, time: string): string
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
  writes: {
    pendingTitle: (system) => `*Ready to change ${system}*`,
    pendingFooter: (system, requester, until) =>
      `Nothing changes in ${system} until ${requester ? `<@${requester}>` : 'the person who asked'} presses Confirm. The change runs in the name of whoever confirms, with their permission in ${system}. Valid until ${until}.`,
    steps: (count) => `${count} ${count === 1 ? 'step' : 'steps'}`,
    confirm: 'Confirm',
    cancel: 'Cancel',
    open: 'Open the request',
    running: (by, system) => `*Confirmed by ${by}. Changing ${system}...*`,
    done: (by) => `*Done. Confirmed by ${by}.*`,
    failed: (by, system, step, total) =>
      `*Confirmed by ${by}, but ${system} refused step ${step} of ${total}.*`,
    answered: (system, message) => `${system} answered: ${message}`,
    nothingChanged: (system) => `Nothing changed in ${system}.`,
    partlyDone: (ran) =>
      ran === 1
        ? 'The step before it stayed done; the next ones did not run.'
        : `The ${ran} steps before it stayed done; the next ones did not run.`,
    cancelled: (by, system) => `*Cancelled by ${by}.* Nothing changed in ${system}.`,
    superseded: (system) => `*Replaced by a newer card on this request.* Nothing changed in ${system}.`,
    expired: (system) => `*Expired without confirmation.* Nothing changed in ${system}.`,
    interrupted: (system) =>
      `*Propolis restarted while changing ${system}.* Check ${system} before asking again: some steps may have run.`,
    onlyRequester:
      'Only the person who opened the request can confirm this change. Your click was not recorded.',
    onlyRequesterOrOperator:
      'Only the person who opened the request or an operator of the board can cancel this change.',
    notPending:
      'This change was already confirmed, cancelled or expired. If you still need it, ask again in the thread.',
    noEmail:
      'I could not find your e-mail in Slack or in Propolis, so nothing changed. The change runs in the name of whoever confirms and needs that e-mail.',
    writesOff: 'Changes are off on this board right now, so nothing changed. Tell an operator of the board.',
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
    threadHeading: (requestId) => `${requestId} needs an approval`,
    askApprover: (mention) => `${mention}, only you can approve or decline this.`,
    approvedByYou: (time) => `:white_check_mark: Approved by you at ${time}`,
    declinedByYou: (time) => `:no_entry_sign: Declined by you at ${time}`,
    approvedBy: (mention, time) => `:white_check_mark: Approved by ${mention} at ${time}`,
    declinedBy: (mention, time) => `:no_entry_sign: Declined by ${mention} at ${time}`,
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
  writes: {
    pendingTitle: (system) => `*Pronto para mudar no ${system}*`,
    pendingFooter: (system, requester, until) =>
      `Nada muda no ${system} até ${requester ? `<@${requester}>` : 'quem pediu'} clicar em Confirmar. A mudança roda em nome de quem confirma, com a permissão dessa pessoa no ${system}. Vale até ${until}.`,
    steps: (count) => `${count} ${count === 1 ? 'passo' : 'passos'}`,
    confirm: 'Confirmar',
    cancel: 'Cancelar',
    open: 'Abrir o pedido',
    running: (by, system) => `*Confirmado por ${by}. Mudando o ${system}...*`,
    done: (by) => `*Feito. Confirmado por ${by}.*`,
    failed: (by, system, step, total) =>
      `*Confirmado por ${by}, mas o ${system} recusou o passo ${step} de ${total}.*`,
    answered: (system, message) => `O ${system} respondeu: ${message}`,
    nothingChanged: (system) => `Nada mudou no ${system}.`,
    partlyDone: (ran) =>
      ran === 1
        ? 'O passo anterior ficou feito; os seguintes não rodaram.'
        : `Os ${ran} passos anteriores ficaram feitos; os seguintes não rodaram.`,
    cancelled: (by, system) => `*Mudança cancelada por ${by}.* Nada mudou no ${system}.`,
    superseded: (system) =>
      `*Mudança trocada por um cartão mais novo neste pedido.* Nada mudou no ${system}.`,
    expired: (system) => `*Mudança caducou sem confirmação.* Nada mudou no ${system}.`,
    interrupted: (system) =>
      `*O Própolis reiniciou no meio da mudança no ${system}.* Confira o ${system} antes de pedir de novo: alguns passos podem ter rodado.`,
    onlyRequester: 'Só quem abriu o pedido confirma esta mudança. O clique não foi registrado.',
    onlyRequesterOrOperator: 'Só quem abriu o pedido ou quem opera o quadro cancela esta mudança.',
    notPending:
      'Esta mudança já foi confirmada, cancelada ou caducou. Se ainda precisar dela, peça de novo na thread.',
    noEmail:
      'Não achei seu e-mail no Slack nem no Própolis, então nada mudou. A mudança roda em nome de quem confirma e precisa desse e-mail.',
    writesOff: 'A mudança está desligada neste quadro agora, então nada mudou. Avise quem opera o quadro.',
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
    threadHeading: (requestId) => `${requestId} precisa de uma aprovação`,
    askApprover: (mention) => `${mention}, só você pode aprovar ou recusar.`,
    approvedByYou: (time) => `:white_check_mark: Aprovado por você às ${time}`,
    declinedByYou: (time) => `:no_entry_sign: Recusado por você às ${time}`,
    approvedBy: (mention, time) => `:white_check_mark: Aprovado por ${mention} às ${time}`,
    declinedBy: (mention, time) => `:no_entry_sign: Recusado por ${mention} às ${time}`,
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
