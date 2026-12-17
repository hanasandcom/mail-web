import type { FastifyReply, FastifyRequest } from 'fastify'
import tokenWrapper from '#utils/auth/tokenWrapper.ts'
import { MailAccessDenied } from '#utils/mail/shared.ts'
import { getMailAccess } from '#utils/mail/accounts.ts'
import { getMessage } from '#utils/mail/jmap.ts'
import { isMailAdminConfigError, mailAdminUnavailablePayload } from '#utils/mail/config.ts'
import run from '#db'

const allowed = new Set(['👍', '❤️', '😂', '😮', '🙏'])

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
    const body = req.body as { mailboxUser?: string; emoji?: string; active?: boolean }
    if (!body || !body.emoji || !allowed.has(body.emoji)) return res.status(400).send({ error: 'Choose a supported reaction.' })
    try {
        const access = await getMailAccess(id, body.mailboxUser)
        if (!await getMessage(access.username, access.password, messageId)) return res.status(404).send({ error: 'Message not found.' })
        if (body.active === false) {
            await run('DELETE FROM mail_message_reactions WHERE actor_user_id = $1 AND mailbox_user = $2 AND message_id = $3 AND emoji = $4', [id, access.targetUser, messageId, body.emoji])
        } else {
            await run(`
                INSERT INTO mail_message_reactions (actor_user_id, mailbox_user, message_id, emoji)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (actor_user_id, mailbox_user, message_id, emoji) DO NOTHING
            `, [id, access.targetUser, messageId, body.emoji])
        }
        return res.send({ ok: true, emoji: body.emoji, active: body.active !== false })
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        req.log.error(error)
        return res.status(500).send({ error: 'Unable to save this reaction.' })
    }
}
