import type { FastifyReply, FastifyRequest } from 'fastify'
import tokenWrapper from '#utils/auth/tokenWrapper.ts'
import { MailAccessDenied } from '#utils/mail/shared.ts'
import { getMailAccess } from '#utils/mail/accounts.ts'
import { getMessage } from '#utils/mail/jmap.ts'
import { isMailAdminConfigError, mailAdminUnavailablePayload } from '#utils/mail/config.ts'
import run from '#db'

export async function getMailReminders(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) return res.status(401).send({ error: 'Unauthorized.' })
    const { mailboxUser } = req.query as { mailboxUser?: string }
    try {
        const access = await getMailAccess(id, mailboxUser)
        const { rows } = await run(`
            SELECT id, message_id AS "messageId", subject, sender, created_at AS "createdAt"
              FROM mail_reminders
             WHERE actor_user_id = $1 AND mailbox_user = $2 AND completed_at IS NULL
             ORDER BY created_at DESC
             LIMIT 200
        `, [id, access.targetUser])
        return res.send({ reminders: rows })
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        req.log.error(error)
        return res.status(500).send({ error: 'Unable to load reminders.' })
    }
}

export async function postMailReminder(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) return res.status(401).send({ error: 'Unauthorized.' })
    const body = req.body as { mailboxUser?: string; messageId?: string }
    if (!body?.messageId || body.messageId.length > 512) return res.status(400).send({ error: 'A message is required.' })
    try {
        const access = await getMailAccess(id, body.mailboxUser)
        const message = await getMessage(access.username, access.password, body.messageId)
        if (!message) return res.status(404).send({ error: 'Message not found.' })
        const { rows } = await run(`
            INSERT INTO mail_reminders (actor_user_id, mailbox_user, message_id, subject, sender)
            VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (actor_user_id, mailbox_user, message_id)
            DO UPDATE SET completed_at = NULL, created_at = NOW(), subject = EXCLUDED.subject, sender = EXCLUDED.sender
            RETURNING id, message_id AS "messageId", subject, sender, created_at AS "createdAt"
        `, [id, access.targetUser, body.messageId, message.subject, message.from[0]?.name || message.from[0]?.email || ''])
        return res.send({ reminder: rows[0] })
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        req.log.error(error)
        return res.status(500).send({ error: 'Unable to add this reminder.' })
    }
}

export async function deleteMailReminder(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) return res.status(401).send({ error: 'Unauthorized.' })
    const { id: reminderId } = req.params as { id: string }
    if (!/^\d{1,18}$/.test(reminderId)) return res.status(400).send({ error: 'A valid reminder is required.' })
    try {
        const { rows } = await run(`
            UPDATE mail_reminders SET completed_at = NOW()
             WHERE id = $1 AND actor_user_id = $2 AND completed_at IS NULL
             RETURNING id
        `, [reminderId, id])
        return rows.length ? res.send({ ok: true }) : res.status(404).send({ error: 'Reminder not found.' })
    } catch (error) {
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        req.log.error(error)
        return res.status(500).send({ error: 'Unable to update this reminder.' })
    }
}
