'use client'

import { authHeaders, fetchWithTimeout, mailApiUrl, postJson } from './client.transport'

export type DraftAttachment = { name: string, type: string, size: number, contentBase64: string }

export async function sendMail(body: {
    mailboxUser?: string
    to: string
    cc?: string
    bcc?: string
    replyTo?: string
    subject: string
    textBody: string
    htmlBody?: string
    attachments?: DraftAttachment[]
}, idempotencyKey = crypto.randomUUID()) {
    return postJson('/mail/send', body, { 'Idempotency-Key': idempotencyKey }) as Promise<{
        ok: boolean
        mailboxUser: string
        sentMailboxId: string | null
        sentMessageId: string | null
    } | null>
}

export function createMailbox(body: { mailboxUser?: string, name: string, parentId?: string | null }) {
    return postJson('/mail/mailboxes', body)
}

export function createFilter(body: {
    mailboxUser?: string
    name: string
    enabled?: boolean
    criteria: { field: 'from' | 'subject' | 'body' | 'senderDomain', contains: string }
    action: { type: 'move', mailboxName: string, markRead?: boolean }
}) {
    return postJson('/mail/filters', body)
}

export async function deleteFilter(id: number, mailboxUser?: string) {
    const headers = authHeaders()
    const search = mailboxUser ? `?mailboxUser=${encodeURIComponent(mailboxUser)}` : ''
    const response = await fetchWithTimeout(mailApiUrl(`/mail/filters/${id}${search}`), { method: 'DELETE', headers }, 15_000)
    if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string }
        throw new Error(payload.error || 'Unable to delete filter.')
    }
}

export function createMailReminder(messageId: string, mailboxUser?: string) {
    return postJson('/mail/reminders', { messageId, ...(mailboxUser ? { mailboxUser } : {}) })
}

export async function completeMailReminder(id: number) {
    const headers = authHeaders()
    const response = await fetchWithTimeout(mailApiUrl(`/mail/reminders/${encodeURIComponent(String(id))}`), { method: 'DELETE', headers }, 15_000)
    if (!response.ok) {
        const payload = await response.json().catch(() => ({})) as { error?: string }
        throw new Error(payload.error || 'Unable to complete reminder.')
    }
}

export function sendMailReaction(messageId: string, body: { mailboxUser?: string, emoji: string }, idempotencyKey = crypto.randomUUID()) {
    return postJson(`/mail/message/${encodeURIComponent(messageId)}/reactions`, body, { 'Idempotency-Key': idempotencyKey }) as Promise<{
        ok: true
        emoji: string
        sent: true
        messageId: string | null
        sentMessageId: string | null
    }>
}

export function messageAction(messageId: string, body: {
    mailboxUser?: string
    action: 'read' | 'unread' | 'flag' | 'unflag' | 'archive' | 'junk' | 'ham' | 'trash' | 'restore' | 'move' | 'snooze' | 'ignore' | 'report-illegal' | 'label' | 'unimportant'
    targetMailboxId?: string
    targetMailboxName?: string
    labelName?: string
    snoozedUntil?: string
}) {
    return postJson(`/mail/message/${encodeURIComponent(messageId)}/action`, body)
}
