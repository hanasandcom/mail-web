import { MailAccessDenied } from '#utils/mail/shared.ts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import tokenWrapper from '#utils/auth/tokenWrapper.ts'
import { getMailAccess } from '#utils/mail/accounts.ts'
import { isMailAdminConfigError, isMailServiceConnectionError, mailAdminUnavailablePayload, mailServiceUnavailablePayload } from '#utils/mail/config.ts'
import { downloadBlob } from '#utils/mail/jmap.ts'
import { contentDispositionFilename, safeRasterPreviewType } from '#utils/mail/blobResponsePolicy.ts'

const MAX_PREVIEW_BYTES = 20 * 1024 * 1024

export default async function getMailImagePreview(req: FastifyRequest, res: FastifyReply) {
    const { valid, id } = await tokenWrapper(req, res)
    if (!valid || !id) {
        if (res.sent) return res
        return res.status(401).send({ error: 'Unauthorized.' })
    }
    const params = req.params as { mailboxUser: string, blobId: string, name: string }
    try {
        const access = await getMailAccess(id, params.mailboxUser)
        const upstream = await downloadBlob(access.username, access.password, params.blobId, params.name)
        const contentLength = Number(upstream.headers.get('content-length') || 0)
        if (contentLength > MAX_PREVIEW_BYTES) {
            await upstream.body?.cancel()
            return res.status(413).send({ error: 'Image is too large to preview.' })
        }
        const bytes = await readLimitedBody(upstream, MAX_PREVIEW_BYTES)
        if (!bytes) return res.status(413).send({ error: 'Image is too large to preview.' })
        const type = safeRasterPreviewType(upstream.headers.get('content-type') || '', params.name, bytes)
        if (!type) return res.status(415).send({ error: 'This attachment is not a supported safe image.' })
        res.header('Content-Type', type)
        res.header('Content-Disposition', `attachment; ${contentDispositionFilename(params.name)}`)
        res.header('X-Mail-Preview-Type', type)
        res.header('X-Content-Type-Options', 'nosniff')
        res.header('Content-Security-Policy', "default-src 'none'; sandbox")
        res.header('Cache-Control', 'private, no-store')
        return res.send(bytes)
    } catch (error) {
        if (error instanceof MailAccessDenied) return res.status(403).send({ error: error.message })
        if (isMailAdminConfigError(error)) return res.status(503).send(mailAdminUnavailablePayload())
        if (isMailServiceConnectionError(error)) return res.status(502).send(mailServiceUnavailablePayload('fetching the image preview'))
        req.log.error(error)
        return res.status(500).send({ error: error instanceof Error ? error.message : 'Unable to fetch image preview.' })
    }
}

async function readLimitedBody(response: Response, limit: number) {
    const reader = response.body?.getReader()
    if (!reader) return Buffer.alloc(0)
    const chunks: Uint8Array[] = []
    let size = 0
    while (true) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) {
            await reader.cancel()
            return null
        }
        chunks.push(value)
    }
    return Buffer.concat(chunks, size)
}
