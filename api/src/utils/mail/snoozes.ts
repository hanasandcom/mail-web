import run from '#db'
import { ensureMailbox } from './jmapMailbox.ts'
import { moveMessage } from './jmapMessages.ts'

export async function scheduleMailSnooze(input: {
    actorUserId: string
    mailboxUser: string
    messageId: string
    originalMailboxId: string
    snoozedUntil: Date
}) {
    await run(`
        INSERT INTO mail_snoozes (actor_user_id, mailbox_user, message_id, original_mailbox_id, snoozed_until)
        VALUES ($1, $2, $3, $4, $5)
        ON CONFLICT (mailbox_user, message_id) DO UPDATE
            SET actor_user_id = EXCLUDED.actor_user_id,
                original_mailbox_id = EXCLUDED.original_mailbox_id,
                snoozed_until = EXCLUDED.snoozed_until,
                created_at = NOW()
    `, [input.actorUserId, input.mailboxUser, input.messageId, input.originalMailboxId, input.snoozedUntil])
}

export async function cancelMailSnooze(mailboxUser: string, messageId: string) {
    await run('DELETE FROM mail_snoozes WHERE mailbox_user = $1 AND message_id = $2', [mailboxUser, messageId])
}

export async function restoreDueMailSnoozes(input: { mailboxUser: string; username: string; password: string }) {
    const { rows } = await run(`
        SELECT message_id, original_mailbox_id
          FROM mail_snoozes
         WHERE mailbox_user = $1 AND snoozed_until <= NOW()
         ORDER BY snoozed_until ASC
         LIMIT 10
    `, [input.mailboxUser])
    if (!rows.length) return
    const snoozedMailboxId = await ensureMailbox(input.username, input.password, 'Snoozed')
    for (const item of rows as Array<{ message_id: string; original_mailbox_id: string }>) {
        await moveMessage(input.username, input.password, item.message_id, item.original_mailbox_id, {}, snoozedMailboxId ? [snoozedMailboxId] : [])
        await cancelMailSnooze(input.mailboxUser, item.message_id)
    }
}
