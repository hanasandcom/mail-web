import { expect, test } from 'bun:test'
import nodemailer from 'nodemailer'
import { buildEmailReactionAlternatives, readEmailReaction, reactionSendKey } from '../src/utils/mail/reactionMessages.ts'
import { smtpBodyOptions } from '../src/utils/mail/smtp.ts'

test('reaction MIME keeps the RFC 9078 part first, then Google JSON and readable fallbacks', async () => {
    const transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' })
    const info = await transport.sendMail({
        from: 'sender@example.test',
        to: 'recipient@example.test',
        subject: 'Re: Hello',
        inReplyTo: '<original@example.test>',
        references: ['<earlier@example.test>', '<original@example.test>'],
        ...smtpBodyOptions({ textBody: 'ignored fallback', alternatives: buildEmailReactionAlternatives('sender@example.test', '👍') }),
    })
    const raw = info.message.toString('utf8')
    const rfcPart = raw.indexOf('Content-Disposition: reaction')
    const readableText = raw.indexOf('sender@example.test reacted with =F0=9F=91=8D')
    const googlePart = raw.indexOf('Content-Type: text/vnd.google.email-reaction+json; charset=utf-8')
    const htmlPart = raw.indexOf('Content-Type: text/html; charset=utf-8')
    expect(raw).toContain('In-Reply-To: <original@example.test>')
    expect(raw).toContain('References: <earlier@example.test> <original@example.test>')
    expect(rfcPart).toBeGreaterThan(-1)
    expect(rfcPart).toBeLessThan(readableText)
    expect(readableText).toBeLessThan(googlePart)
    expect(googlePart).toBeLessThan(htmlPart)
    expect(raw).toContain('{"version":1,"emoji":"=F0=9F=91=8D"}')
    await transport.close()
})

test('reaction HTML fallback escapes the sender', () => {
    const alternatives = buildEmailReactionAlternatives('<sender@example.test>', '❤️')
    expect(alternatives.at(-1)?.content).toContain('&lt;sender@example.test&gt; reacted with ❤️')
})

test('recognizes direct Google reaction JSON and RFC 9078 parts', () => {
    expect(readEmailReaction({
        bodyStructure: { type: 'multipart/alternative', subParts: [
            { type: 'text/plain', partId: 'plain' },
            { type: 'text/vnd.google.email-reaction+json', partId: 'google' },
        ] },
        bodyValues: { plain: { value: 'Alex reacted with 👍' }, google: { value: '{"version":1,"emoji":"👍"}' } },
    })).toEqual({ emoji: '👍', format: 'google' })

    expect(readEmailReaction({
        bodyStructure: { type: 'multipart/alternative', subParts: [
            { type: 'text/plain', disposition: 'reaction', partId: 'reaction' },
            { type: 'text/html', partId: 'html' },
        ] },
        bodyValues: { reaction: { value: '❤️\r\n' } },
    })).toEqual({ emoji: '❤️', format: 'rfc9078' })
})

test('rejects malformed JSON and multi-emoji content', () => {
    expect(readEmailReaction({
        bodyStructure: { type: 'multipart/alternative', subParts: [
            { type: 'text/vnd.google.email-reaction+json', partId: 'google' },
            { type: 'text/plain', disposition: 'reaction', partId: 'rfc' },
        ] },
        bodyValues: { google: { value: '{bad json' }, rfc: { value: '👍 😀' } },
    })).toBeNull()
})

test('logical reaction idempotency is stable across retries and distinct across emoji or mailbox', () => {
    const key = reactionSendKey('actor', 'mailbox', 'message', '👍')
    expect(reactionSendKey('actor', 'mailbox', 'message', '👍')).toBe(key)
    expect(reactionSendKey('actor', 'mailbox', 'message', '😂')).not.toBe(key)
    expect(reactionSendKey('other-actor', 'mailbox', 'message', '👍')).not.toBe(key)
    expect(reactionSendKey('actor', 'other-mailbox', 'message', '👍')).not.toBe(key)
})
