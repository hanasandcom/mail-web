import { MailAccessDenied } from '#utils/mail/shared.ts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import tokenWrapper from '#utils/auth/tokenWrapper.ts'
import { getMailAccess } from '#utils/mail/accounts.ts'
import { isMailAdminConfigError, mailAdminUnavailablePayload } from '#utils/mail/config.ts'
import { ensureMailbox, getMessage, moveMessage, patchMessageKeywords } from '#utils/mail/jmap.ts'
import { createMailRule } from '#utils/mail/filters.ts'
import { cancelMailSnooze, scheduleMailSnooze } from '#utils/mail/snoozes.ts'
import run from '#db'

type ActionBody = {
    mailboxUser?: string
    action: 'read' | 'unread' | 'flag' | 'unflag' | 'archive' | 'junk' | 'ham' | 'trash' | 'restore' | 'move' | 'unimportant' | 'label' | 'snooze' | 'ignore' | 'report-illegal'
    targetMailboxId?: string
    targetMailboxName?: string
    labelName?: string
    snoozedUntil?: string
}

export default async function postMailAction(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) {
        if (res.sent) return res
        return res.status(401).send({ error: 'Unauthorized.' })
    }

    const params = req.params as { id: string }
    const body = req.body as ActionBody

    try {
        const access = await getMailAccess(id, body.mailboxUser)
        if (body.action === 'read') {
            await patchMessageKeywords(access.username, access.password, params.id, { '$seen': true })
        } else if (body.action === 'unread') {
            await patchMessageKeywords(access.username, access.password, params.id, { '$seen': null })
        } else if (body.action === 'flag') {
            await patchMessageKeywords(access.username, access.password, params.id, { '$flagged': true })
        } else if (body.action === 'unflag') {
            await patchMessageKeywords(access.username, access.password, params.id, { '$flagged': null })
        } else if (body.action === 'unimportant') {
            await patchMessageKeywords(access.username, access.password, params.id, { notimportant: true })
        } else if (body.action === 'label') {
            const label = body.labelName?.trim().replace(/[\r\n\0]/g, '').slice(0, 64)
            if (!label) return res.status(400).send({ error: 'Enter a label name.' })
            const message = await getMessage(access.username, access.password, params.id)
            if (!message) return res.status(404).send({ error: 'This message is no longer available.' })
            const labelMailboxId = await ensureMailbox(access.username, access.password, label)
            if (!labelMailboxId) return res.status(500).send({ error: 'Unable to create this label.' })
            await moveMessage(access.username, access.password, params.id, labelMailboxId)
        } else if (body.action === 'ignore') {
            const message = await getMessage(access.username, access.password, params.id)
            const sender = message?.from[0]?.email
            if (!message || !sender) return res.status(404).send({ error: 'This message has no sender address to ignore.' })
            await createMailRule(access.targetUser, {
                name: `Ignore ${sender}`, enabled: true,
                criteria: { field: 'from', contains: sender },
                action: { type: 'move', mailboxName: 'Junk', markRead: true },
            })
            const junkMailboxId = await ensureMailbox(access.username, access.password, 'Junk', 'junk')
            if (junkMailboxId) await moveMessage(access.username, access.password, params.id, junkMailboxId, { '$junk': true, '$seen': true }, message.mailboxIds)
        } else if (body.action === 'report-illegal') {
            if (!await getMessage(access.username, access.password, params.id)) return res.status(404).send({ error: 'This message is no longer available.' })
            await run(`
                INSERT INTO mail_content_reports (actor_user_id, mailbox_user, message_id, report_type)
                VALUES ($1, $2, $3, 'illegal_content')
                ON CONFLICT (actor_user_id, mailbox_user, message_id, report_type) DO NOTHING
            `, [id, access.targetUser, params.id])
        } else if (body.action === 'snooze') {
            const until = new Date(body.snoozedUntil || '')
            const originalMailboxId = body.targetMailboxId
            const now = Date.now()
            if (!originalMailboxId || Number.isNaN(until.getTime()) || until.getTime() < now + 60_000 || until.getTime() > now + 90 * 24 * 60 * 60 * 1000) {
                return res.status(400).send({ error: 'Choose a snooze time between one minute and 90 days from now.' })
            }
            const message = await getMessage(access.username, access.password, params.id)
            if (!message?.mailboxIds.includes(originalMailboxId)) return res.status(400).send({ error: 'Choose a folder that contains this message.' })
            const snoozedMailboxId = await ensureMailbox(access.username, access.password, 'Snoozed')
            if (!snoozedMailboxId) return res.status(500).send({ error: 'Unable to create the Snoozed folder.' })
            await scheduleMailSnooze({ actorUserId: id, mailboxUser: access.targetUser, messageId: params.id, originalMailboxId, snoozedUntil: until })
            try {
                await moveMessage(access.username, access.password, params.id, snoozedMailboxId, {}, message.mailboxIds)
            } catch (error) {
                await cancelMailSnooze(access.targetUser, params.id)
                throw error
            }
        } else {
            const targetMailboxId = body.targetMailboxId
                || (body.targetMailboxName ? await ensureMailbox(access.username, access.password, body.targetMailboxName) : null)
                || (body.action === 'archive' ? await ensureMailbox(access.username, access.password, 'Archive') : null)
                || (body.action === 'junk' ? await ensureMailbox(access.username, access.password, 'Junk', 'junk') : null)
                || (body.action === 'ham' ? await ensureMailbox(access.username, access.password, 'Inbox', 'inbox') : null)
                || (body.action === 'trash' ? await ensureMailbox(access.username, access.password, 'Trash', 'trash') : null)
                || (body.action === 'restore' ? await ensureMailbox(access.username, access.password, 'Inbox', 'inbox') : null)

            if (!targetMailboxId) {
                return res.status(400).send({ error: 'Missing target mailbox.' })
            }

            const keywordPatch: Record<string, boolean | null> = {}
            if (body.action === 'archive') {
                keywordPatch.$seen = true
            } else if (body.action === 'junk') {
                keywordPatch.$junk = true
                keywordPatch.$seen = true
            } else if (body.action === 'ham' || body.action === 'restore') {
                keywordPatch.$junk = null
                keywordPatch.$deleted = null
            } else if (body.action === 'trash') {
                keywordPatch.$deleted = true
            }

            const message = await getMessage(access.username, access.password, params.id)
            if (!message) return res.status(404).send({ error: 'This message is no longer available.' })
            await moveMessage(access.username, access.password, params.id, targetMailboxId, keywordPatch, message.mailboxIds)
        }

        return res.send({ ok: true })
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) {
            return res.status(503).send(mailAdminUnavailablePayload())
        }

        req.log.error(error)
        return res.status(500).send({ error: error instanceof Error ? error.message : 'Unable to update message.' })
    }
}
