import { expect, test } from 'bun:test'
import { responseClosed, withDeadline } from '../src/handlers/mail/getOverview.ts'

test('mail overview deadline aborts the underlying JMAP work before returning its fallback', async () => {
    const controller = new AbortController()
    const result = await withDeadline(
        new Promise<string>(() => {}),
        1,
        'degraded overview',
        () => controller.abort(new Error('Mail overview deadline exceeded.')),
    )

    expect(result).toBe('degraded overview')
    expect(controller.signal.aborted).toBe(true)
})

test('overview only writes to an open response with unsent headers', () => {
    for (const sent of [false, true]) {
        for (const destroyed of [false, true]) {
            for (const headersSent of [false, true]) {
                expect(responseClosed({ sent, raw: { destroyed, headersSent } })).toBe(sent || destroyed || headersSent)
            }
        }
    }
})
