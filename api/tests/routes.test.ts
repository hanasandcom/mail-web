import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createServer } from '../src/server.ts'

let app: Awaited<ReturnType<typeof createServer>>

beforeEach(async () => {
    app = await createServer()
    await app.ready()
})

afterEach(async () => {
    await app.close()
})

test('registers every browser Mail API route on the dedicated service', async () => {
    const routes = [
        { method: 'GET', url: '/api/mail/overview' },
        { method: 'GET', url: '/api/mail/search' },
        { method: 'POST', url: '/api/mail/send' },
        { method: 'POST', url: '/api/mail/mailboxes' },
        { method: 'POST', url: '/api/mail/message/:id/action' },
        { method: 'GET', url: '/api/mail/message/:id/reactions' },
        { method: 'POST', url: '/api/mail/message/:id/reactions' },
        { method: 'GET', url: '/api/mail/reminders' },
        { method: 'POST', url: '/api/mail/reminders' },
        { method: 'DELETE', url: '/api/mail/reminders/:id' },
        { method: 'GET', url: '/api/mail/message/:id/reputation' },
        { method: 'POST', url: '/api/mail/filters' },
        { method: 'DELETE', url: '/api/mail/filters/:id' },
        { method: 'GET', url: '/api/mail/blob/:mailboxUser/:blobId/:name' },
        { method: 'GET', url: '/api/mail/image-preview/:mailboxUser/:blobId/:name' },
        { method: 'GET', url: '/api/internal/support/mail/inbox' },
        { method: 'POST', url: '/api/internal/support/mail/send' },
    ] as const
    for (const route of routes) {
        expect(app.hasRoute(route)).toBe(true)
    }
})

test('keeps internal Support mail routes behind their service key', async () => {
    const previousKey = process.env.MAIL_SUPPORT_BRIDGE_KEY
    delete process.env.MAIL_SUPPORT_BRIDGE_KEY
    try {
        const inbox = await app.inject({ method: 'GET', url: '/api/internal/support/mail/inbox' })
        const send = await app.inject({ method: 'POST', url: '/api/internal/support/mail/send', payload: { to: 'customer@example.com' } })
        expect(inbox.statusCode).toBe(403)
        expect(send.statusCode).toBe(403)
        expect(inbox.json()).toEqual({ error: 'Forbidden' })
    } finally {
        if (previousKey === undefined) delete process.env.MAIL_SUPPORT_BRIDGE_KEY
        else process.env.MAIL_SUPPORT_BRIDGE_KEY = previousKey
    }
})

test('rejects overview requests with no valid Identity session', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/mail/overview', headers: { authorization: 'Bearer token', id: 'user' } })
    expect(response.statusCode).toBe(401)
})

test('allows Identity device proof headers on dashboard Mail preflight', async () => {
    const response = await app.inject({
        method: 'OPTIONS',
        url: '/api/mail/overview',
        headers: {
            origin: 'https://hanasand.com',
            'access-control-request-method': 'GET',
            'access-control-request-headers': 'authorization,content-type,dpop,id,x-device-public-jwk,x-device-proof-url,x-device-proof-method',
        },
    })
    expect(response.statusCode).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe('https://hanasand.com')
    expect(response.headers['access-control-allow-headers']).toContain('x-device-public-jwk')
    expect(response.headers['access-control-allow-headers']).toContain('x-device-proof-url')
    expect(response.headers['access-control-allow-headers']).toContain('x-device-proof-method')
})
