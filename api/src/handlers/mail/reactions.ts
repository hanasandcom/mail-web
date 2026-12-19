import type { FastifyReply, FastifyRequest } from 'fastify'
import tokenWrapper from '#utils/auth/tokenWrapper.ts'
import { MailAccessDenied } from '#utils/mail/shared.ts'
import { getMailAccess } from '#utils/mail/accounts.ts'
import { getMessage, storeSentMessage } from '#utils/mail/jmap.ts'
import { isMailAdminConfigError, isMailServiceConnectionError, mailAdminUnavailablePayload, mailServiceUnavailablePayload } from '#utils/mail/config.ts'
import { buildEmailReactionAlternatives, isMailReactionEmoji, reactionSendKey } from '#utils/mail/reactionMessages.ts'
import { sendMailViaSmtp } from '#utils/mail/smtp.ts'
import { claimMailSend, finishMailSend, mailSendPayloadHash, updateMailSendResponse } from '#utils/mail/sendIdempotency.ts'
import run from '#db'

export async function getMailReactions(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) return res.status(401).send({ error: 'Unauthorized.' })
    const { id: messageId } = req.params as { id: string }
    const { mailboxUser } = req.query as { mailboxUser?: string }
    try {
        const access = await getMailAccess(id, mailboxUser)
        if (!await getMessage(access.username, access.password, messageId)) return res.status(404).send({ error: 'Message not found.' })
        const { rows } = await run(`
            SELECT emoji, COUNT(*)::int AS count, BOOL_OR(actor_user_id = $3) AS mine
              FROM mail_message_reactions
             WHERE mailbox_user = $1 AND message_id = $2
             GROUP BY emoji
        `, [access.targetUser, messageId, id])
        const counts: Record<string, number> = {}
        const mine: string[] = []
        for (const row of rows as Array<{ emoji: string; count: number; mine: boolean }>) {
            counts[row.emoji] = row.count
            if (row.mine) mine.push(row.emoji)
        }
        return res.send({ counts, mine })
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        req.log.error(error)
        return res.status(500).send({ error: 'Unable to load message reactions.' })
    }
}

export async function postMailReaction(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) return res.status(401).send({ error: 'Unauthorized.' })

    const { id: messageId } = req.params as { id: string }
    const body = req.body as { mailboxUser?: string; emoji?: string }
    const idempotencyKey = singleHeader(req.headers['idempotency-key'])
    if (!body || !isMailReactionEmoji(body.emoji)) return res.status(400).send({ error: 'Choose a supported reaction.' })
    if (!idempotencyKey || idempotencyKey.length < 16 || idempotencyKey.length > 200 || /[\r\n]/.test(idempotencyKey)) {
        return res.status(400).send({ error: 'Idempotency-Key must contain 16-200 characters.', code: 'INVALID_IDEMPOTENCY_KEY' })
    }

    try {
        const access = await getMailAccess(id, body.mailboxUser)
        if (access.canSend === false) return res.status(403).send({ error: 'Sending mail is not allowed for this mailbox.' })
        const original = await getMessage(access.username, access.password, messageId)
        if (!original) return res.status(404).send({ error: 'Message not found.' })
        const originalMessageId = normalizeMessageId(original.messageId?.[0])
        if (!originalMessageId) return res.status(409).send({ error: 'This message has no valid Message-ID for a threaded reaction.', code: 'MAIL_REACTION_NO_MESSAGE_ID' })
        const recipient = original.replyTo[0] || original.from[0]
        if (!recipient?.email) return res.status(409).send({ error: 'This message has no reply destination.', code: 'MAIL_REACTION_NO_REPLY_DESTINATION' })

        const sender = access.address
        const fallback = `${sender} reacted with ${body.emoji}`
        const subject = /^re\s*:/i.test(original.subject) ? original.subject : `Re: ${original.subject || '(No subject)'}`
        const references = normalizeReferences([
            ...(original.references || []),
            originalMessageId,
        ])
        const payload = {
            mailboxUser: access.targetUser,
            to: recipient.email,
            subject,
            textBody: fallback,
            emoji: body.emoji,
            inReplyTo: originalMessageId,
            references,
        }
        const payloadHash = mailSendPayloadHash(access.targetUser, payload)
        const sendKey = reactionSendKey(id, access.targetUser, messageId, body.emoji)
        let claim: Awaited<ReturnType<typeof claimMailSend>>
        try {
            claim = await claimMailSend(id, access.targetUser, sendKey, payloadHash)
        } catch (error) {
            req.log.error(error)
            return res.status(503).send({ error: 'A durable send record is unavailable. The reaction was not sent.', code: 'MAIL_SEND_RECORD_UNAVAILABLE', retryable: true })
        }
        if (!claim.inserted) {
            if (claim.payloadHash !== payloadHash) return res.status(409).send({ error: 'This reaction has already been sent with different message details.', code: 'MAIL_REACTION_ALREADY_SENT' })
            if (claim.status === 'sent' && claim.responseBody) return res.header('Cache-Control', 'no-store, private, max-age=0, must-revalidate').status(claim.responseStatus || 201).send(claim.responseBody)
            if (claim.status === 'failed' && claim.responseBody) return res.header('Cache-Control', 'no-store, private, max-age=0, must-revalidate').status(claim.responseStatus || 500).send(claim.responseBody)
            if (claim.status === 'uncertain') return res.header('Cache-Control', 'no-store, private, max-age=0, must-revalidate').status(claim.responseStatus || 502).send(claim.responseBody || { error: 'The reaction may have reached the mail server. Check Sent before trying again.', code: 'MAIL_SEND_OUTCOME_UNKNOWN', retryable: false })
            return res.status(409).send({ error: 'This reaction is already being sent. Retry shortly; it will not send a second copy.', code: 'MAIL_SEND_IN_PROGRESS', retryable: true })
        }

        const from = { email: access.address, name: access.targetUser }
        const alternatives = buildEmailReactionAlternatives(sender, body.emoji)
        let smtpAttempted = false
        let smtpAccepted = false
        try {
            smtpAttempted = true
            const sent = await sendMailViaSmtp({
                username: access.username,
                password: access.password,
                from,
                to: [recipient],
                subject,
                textBody: fallback,
                alternatives,
                inReplyTo: originalMessageId,
                references,
            })
            smtpAccepted = true
            const responseBody: { ok: true; emoji: string; sent: true; messageId: string | null; sentMessageId: string | null } = { ok: true, emoji: body.emoji, sent: true, messageId: sent.messageId || null, sentMessageId: null }
            await finishMailSend(id, access.targetUser, sendKey, 'sent', 201, responseBody)
            const sentCopy = await storeSentMessage({
                username: access.username, password: access.password, from, to: [recipient], subject, textBody: fallback,
                inReplyTo: originalMessageId, references,
            }).catch(error => {
                req.log.warn({ error, mailboxUser: access.targetUser }, 'Reaction was sent but saving it to Sent failed')
                return null
            })
            if (sentCopy) responseBody.sentMessageId = sentCopy.sentMessageId
            await run(`INSERT INTO mail_message_reactions (actor_user_id, mailbox_user, message_id, emoji)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (actor_user_id, mailbox_user, message_id, emoji) DO NOTHING`, [id, access.targetUser, messageId, body.emoji]).catch(error => {
                req.log.warn({ error, messageId }, 'Reaction was sent but its count could not be updated')
            })
            const finalBody = { ...responseBody }
            await updateMailSendResponse(id, access.targetUser, sendKey, finalBody).catch(error => {
                req.log.warn({ error }, 'Unable to update stored reaction send response')
            })
            return res.header('Cache-Control', 'no-store, private, max-age=0, must-revalidate').status(201).send(finalBody)
        } catch (error) {
            const uncertain = smtpAttempted && !smtpAccepted && !isRecipientRejectedError(error)
            const status = uncertain ? 502 : isRecipientRejectedError(error) ? 400 : isMailAdminConfigError(error) ? 503 : isMailServiceConnectionError(error) ? 502 : 500
            const payload = uncertain
                ? { error: 'The reaction may have reached the mail server. Check Sent before trying again.', code: 'MAIL_SEND_OUTCOME_UNKNOWN', retryable: false }
                : isRecipientRejectedError(error)
                    ? { error: 'The mail server rejected the reply destination.', code: 'MAIL_RECIPIENT_REJECTED', retryable: false }
                    : isMailServiceConnectionError(error)
                        ? mailServiceUnavailablePayload('sending the reaction')
                        : { error: error instanceof Error ? error.message : 'Unable to send this reaction.' }
            await finishMailSend(id, access.targetUser, sendKey, uncertain ? 'uncertain' : 'failed', status, payload).catch(recordError => {
                req.log.error({ error: recordError, originalError: error }, 'Unable to persist failed reaction send state')
            })
            throw Object.assign(error instanceof Error ? error : new Error('Unable to send this reaction.'), { reactionResponse: { status, payload } })
        }
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        const details = error && typeof error === 'object' ? (error as { reactionResponse?: { status: number; payload: Record<string, unknown> } }).reactionResponse : undefined
        if (details) return res.header('Cache-Control', 'no-store, private, max-age=0, must-revalidate').status(details.status).send(details.payload)
        req.log.error(error)
        return res.status(500).send({ error: 'Unable to send this reaction.' })
    }
}

function singleHeader(value: string | string[] | undefined) {
    return typeof value === 'string' ? value.trim() : ''
}

function normalizeMessageId(value: string | undefined) {
    if (!value || /[\r\n<>]/.test(value.replace(/^<[^<>]+>$/, ''))) return null
    const id = value.trim().replace(/^<|>$/g, '')
    return id && !/[\s<>]/.test(id) ? `<${id}>` : null
}

function normalizeReferences(values: string[]) {
    const references = values.map(value => normalizeMessageId(value)).filter((value): value is string => Boolean(value))
    return [...new Set(references)].slice(-20)
}

function isRecipientRejectedError(error: unknown) {
    return error instanceof Error && /recipient|relay not allowed|550 5\.1\./i.test(error.message)
}
