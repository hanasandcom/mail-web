import type { MailAttachment, MailMessage, MailMessageSummary } from './types.ts'
import type { EmailRecord, JmapSession } from './jmapTypes.ts'
import { attributeContactSenders } from './contactSender.ts'
import { normalizeMessageText, stripHtml } from './helpers.ts'
import { getMailSession, jmapCall } from './jmapSession.ts'
import { readEmailReaction } from './reactionMessages.ts'

export async function listMessages(username: string, password: string, mailboxId: string, limit = 50) {
    return (await listMessagePage(username, password, mailboxId, undefined, limit)).messages
}

export async function listMessagePage(username: string, password: string, mailboxId: string, after?: string, limit = 50, context?: MailSessionContext, signal?: AbortSignal) {
    return queryMessagePage(username, password, mailboxId, { inMailbox: mailboxId }, after, limit, context, signal)
}

export async function searchMessagePage(username: string, password: string, mailboxId: string, text: string, after?: string, limit = 50) {
    return queryMessagePage(username, password, mailboxId, { inMailbox: mailboxId, text }, after, limit)
}

type MailSessionContext = Awaited<ReturnType<typeof getMailSession>>

async function queryMessagePage(username: string, password: string, mailboxId: string, filter: Record<string, string>, after?: string, limit = 50, context?: MailSessionContext, signal?: AbortSignal) {
    const { session, accountId } = context || await getMailSession(username, password, signal)
    const query = await jmapCall<{ ids?: string[] }>(username, password, session, [
        ['Email/query', { accountId, filter, sort: [{ property: 'receivedAt', isAscending: false }], limit: limit + 1,
            ...(after ? { anchor: after, anchorOffset: 1 } : {}) }, 'query']
    ], undefined, signal)
    const ids = query.ids || []
    const pageIds = ids.slice(0, limit)
    const messages = pageIds.length ? await getEmailsByIds(username, password, session, accountId, pageIds, false, signal) : []
    const byId = new Map(messages.map(message => [message.id, message]))
    return {
        messages: pageIds.flatMap(id => byId.has(id) ? [toSummary(byId.get(id)!)] : []),
        nextCursor: ids.length > limit ? pageIds.at(-1)! : null,
    }
}

export async function getMessage(username: string, password: string, messageId: string, context?: MailSessionContext, signal?: AbortSignal) {
    const { session, accountId } = context || await getMailSession(username, password, signal)
    const messages = await getEmailsByIds(username, password, session, accountId, [messageId], true, signal)
    return messages[0] ? toMessage(messages[0]) : null
}

export async function moveMessage(username: string, password: string, messageId: string, mailboxId: string, keywordPatch: Record<string, boolean | null> = {}, sourceMailboxIds: string[] = []) {
    const { session, accountId } = await getMailSession(username, password)
    const mailboxPatch = Object.fromEntries([
        ...sourceMailboxIds.filter(id => id !== mailboxId).map(id => [`mailboxIds/${id}`, false]),
        [`mailboxIds/${mailboxId}`, true],
    ])
    await jmapCall(username, password, session, [
        ['Email/set', { accountId, update: { [messageId]: { ...mailboxPatch, ...Object.fromEntries(Object.entries(keywordPatch).map(([key, value]) => [`keywords/${key}`, value])) } } }, 'move']
    ])
}

export async function patchMessageKeywords(username: string, password: string, messageId: string, keywords: Record<string, boolean | null>) {
    const { session, accountId } = await getMailSession(username, password)
    await jmapCall(username, password, session, [
        ['Email/set', { accountId, update: { [messageId]: Object.fromEntries(Object.entries(keywords).map(([key, value]) => [`keywords/${key}`, value])) } }, 'keywords']
    ])
}

export async function listInboxMessagesForFiltering(username: string, password: string, mailboxId: string) {
    return listMessages(username, password, mailboxId, 100)
}

async function getEmailsByIds(username: string, password: string, session: JmapSession, accountId: string, ids: string[], includeBody = true, signal?: AbortSignal) {
    const response = await jmapCall<{ list?: EmailRecord[] }>(username, password, session, [
        ['Email/get', {
            accountId,
            ids,
            properties: includeBody
                ? ['id', 'threadId', 'mailboxIds', 'keywords', 'subject', 'preview', 'receivedAt', 'sentAt', 'from', 'to', 'cc', 'bcc', 'replyTo', 'messageId', 'inReplyTo', 'references', 'hasAttachment', 'attachments', 'textBody', 'htmlBody', 'bodyStructure', 'bodyValues', 'header:Received:all']
                : ['id', 'threadId', 'mailboxIds', 'keywords', 'subject', 'preview', 'receivedAt', 'sentAt', 'from', 'to', 'cc', 'hasAttachment'],
            ...(includeBody ? { fetchAllBodyValues: true } : {}),
        }, 'emails']
    ], undefined, signal)

    const messages = response.list || []
    if (includeBody) await attributeContactSenders(messages)
    return messages
}

function toSummary(record: EmailRecord): MailMessageSummary {
    const keywords = record.keywords || {}
    return {
        id: record.id,
        threadId: record.threadId,
        mailboxIds: Object.keys(record.mailboxIds || {}),
        subject: record.subject || '(No subject)',
        preview: record.preview || '',
        receivedAt: record.receivedAt || '',
        sentAt: record.sentAt || '',
        from: record.from || [],
        to: record.to || [],
        cc: record.cc || [],
        hasAttachment: Boolean(record.hasAttachment || record.attachments?.length),
        isRead: Boolean(keywords.$seen),
        isFlagged: Boolean(keywords.$flagged),
        isAnswered: Boolean(keywords.$answered),
        isDraft: Boolean(keywords.$draft),
        isJunk: Boolean(keywords.$junk),
        isDeleted: Boolean(keywords.$deleted),
    }
}

function toMessage(record: EmailRecord): MailMessage {
    const summary = toSummary(record)
    const attachments: MailAttachment[] = (record.attachments || []).map(attachment => ({
        blobId: attachment.blobId,
        name: attachment.name || 'attachment',
        type: attachment.type || 'application/octet-stream',
        size: attachment.size || 0,
        disposition: attachment.disposition,
        cid: attachment.cid || null,
        isInline: attachment.disposition === 'inline' || Boolean(attachment.cid),
    }))

    const htmlId = record.htmlBody?.[0]?.partId
    const textId = record.textBody?.[0]?.partId
    const htmlBody = htmlId ? record.bodyValues?.[htmlId]?.value || '' : ''
    const textBody = textId ? record.bodyValues?.[textId]?.value || '' : normalizeMessageText(stripHtml(htmlBody || record.preview || ''))
    const received = record['header:Received:all'] || []
    const tlsEvidence = received.map(value => value.replace(/\s+/g, ' ').trim()).find(value => /\b(?:ESMTPS|TLSv?1\.[0-3]|SSLv?3)\b/i.test(value))
    const protocol = tlsEvidence?.match(/\b(?:TLSv?1\.[0-3]|SSLv?3)\b/i)?.[0]?.replace(/^TLS/i, 'TLS ') || (tlsEvidence ? 'TLS' : undefined)
    const cipher = tlsEvidence?.match(/\b(?:with cipher|cipher)\s+([^;,)\]]+)/i)?.[1]?.trim()

    return {
        ...summary,
        replyTo: record.replyTo || [],
        bcc: record.bcc || [],
        messageId: record.messageId || [],
        inReplyTo: record.inReplyTo || [],
        references: record.references || [],
        attachments,
        textBody: normalizeMessageText(textBody),
        htmlBody,
        transportSecurity: tlsEvidence ? { status: 'encrypted', protocol, cipher } : { status: 'not-reported' },
        emailReaction: readEmailReaction(record),
    }
}
