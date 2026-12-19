import { describe, expect, it } from 'bun:test'
import { blobResponsePolicy, safeRasterPreviewType } from '#utils/mail/blobResponsePolicy.ts'

describe('attachment response policy', () => {
    it.each([
        ['HTML', 'text/html', '<script>alert(1)</script>'],
        ['SVG', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ])('forces %s attachment bytes to download as inert data', (_label, contentType, body) => {
        const policy = blobResponsePolicy(contentType, 'active-content.file', new TextEncoder().encode(body))
        expect(policy.contentType).toBe('application/octet-stream')
        expect(policy.contentDisposition).toStartWith('attachment;')
        expect(policy.nosniff).toBe('nosniff')
        expect(policy.contentSecurityPolicy).toContain('sandbox')
    })
})

describe('safe image preview response type', () => {
    const png = Buffer.alloc(24)
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(png)
    png.writeUInt32BE(1, 16)
    png.writeUInt32BE(1, 20)

    it.each(['application/octet-stream', ''])('returns the sniffed type when upstream says %s', upstreamType => {
        expect(safeRasterPreviewType(upstreamType, 'photo.png', png)).toBe('image/png')
    })

    it('rejects active image formats and disguised bytes', () => {
        expect(safeRasterPreviewType('image/svg+xml', 'photo.png', png)).toBeNull()
        expect(safeRasterPreviewType('image/png', 'photo.png', new TextEncoder().encode('<script/>'))).toBeNull()
    })
})
