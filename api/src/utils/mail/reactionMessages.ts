import { createHash } from 'node:crypto'

export const MAIL_REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '🙏'] as const
export type MailReactionEmoji = typeof MAIL_REACTION_EMOJIS[number]

import type { EmailBodyPart } from './jmapTypes.ts'


type MailReactionRecord = {
    bodyStructure?: EmailBodyPart | null
    bodyValues?: Record<string, { value?: string }>
}

export function isMailReactionEmoji(value: unknown): value is MailReactionEmoji {
    return typeof value === 'string' && MAIL_REACTION_EMOJIS.includes(value as MailReactionEmoji)
}

export function buildEmailReactionAlternatives(sender: string, emoji: MailReactionEmoji) {
    const fallback = `${sender} reacted with ${emoji}`
    const safeFallback = escapeHtml(fallback)
    return [
        {
            contentType: 'text/plain; charset=utf-8',
            content: `${emoji}\r\n`,
            headers: { 'Content-Disposition': 'reaction' },
        },
        {
            contentType: 'text/plain; charset=utf-8',
            content: `${fallback}\r\n`,
        },
        {
            contentType: 'text/vnd.google.email-reaction+json; charset=utf-8',
            content: JSON.stringify({ version: 1, emoji }),
            contentDisposition: 'inline' as const,
        },
        {
            contentType: 'text/html; charset=utf-8',
            content: `<p>${safeFallback}</p>`,
        },
    ]
}

export function readEmailReaction(record: MailReactionRecord) {
    const structure = record.bodyStructure
    if (!structure) return null
    const outerParts = structure.type?.toLowerCase().startsWith('multipart/')
        ? structure.subParts || []
        : [structure]

    for (const part of outerParts) {
        const value = part.partId ? record.bodyValues?.[part.partId]?.value : undefined
        if (!value || value.length > 512) continue
        if (part.type?.toLowerCase() === 'text/vnd.google.email-reaction+json') {
            try {
                const payload = JSON.parse(value) as { version?: unknown; emoji?: unknown }
                const emoji = singleEmoji(payload.emoji)
                if (payload.version === 1 && emoji) return { emoji, format: 'google' as const }
            } catch {
                // Ignore malformed reaction parts and keep scanning for a valid RFC part.
            }
        }
        if (part.disposition?.toLowerCase() === 'reaction' && part.type?.toLowerCase() === 'text/plain') {
            const emoji = singleEmoji(value.trim())
            if (emoji) return { emoji, format: 'rfc9078' as const }
        }
    }
    return null
}

function singleEmoji(value: unknown): string | null {
    if (typeof value !== 'string') return null
    const candidate = value.trim()
    if (!candidate || candidate.length > 32 || /[\r\n]/.test(candidate)) return null
    const segments = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(candidate)]
    if (segments.length !== 1 || segments[0]?.segment !== candidate || !/\p{Emoji}/u.test(candidate)) return null
    return candidate
}

function escapeHtml(value: string) {
    return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
}

export function reactionSendKey(actorId: string, mailboxUser: string, messageId: string, emoji: string) {
    const digest = createHash('sha256').update([actorId, mailboxUser, messageId, emoji].join('\0')).digest('hex')
    return `mail-reaction:${digest}`
}
