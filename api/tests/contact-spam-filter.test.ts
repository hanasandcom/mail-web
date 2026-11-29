import { expect, test } from 'bun:test'
import { isObviousContactSpam } from '../src/utils/mail/filters.ts'

const message = {
    subject: '[HS-20261026-8620B09C] KmBfhrCwDLrCIqcSLZx',
    from: [{ name: 'OGSLZfXQjZhEKovxRoGQ (via contact form; unverified)', email: 'a.b.o.r.eta.y.5.3.0@gmail.com' }],
} as Parameters<typeof isObviousContactSpam>[0]

test('routes the reported generated contact submission to Junk', () => {
    expect(isObviousContactSpam(message)).toBe(true)
})

test('keeps legitimate contact subjects and unverified arbitrary mail', () => {
    expect(isObviousContactSpam({ ...message, subject: '[HS-20261026-8620B09C] Project proposal' })).toBe(false)
    expect(isObviousContactSpam({ ...message, from: [{ name: 'Alice (via contact form; unverified)', email: 'alice@example.com' }] })).toBe(false)
    expect(isObviousContactSpam({ ...message, subject: 'KmBfhrCwDLrCIqcSLZx' })).toBe(false)
})
