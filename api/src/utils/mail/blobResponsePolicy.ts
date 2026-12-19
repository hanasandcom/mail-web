const INLINE_RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const PDF_SIGNATURE = '%PDF-'
const RASTER_EXTENSIONS: Record<string, Set<string>> = {
    'image/png': new Set(['.png']),
    'image/jpeg': new Set(['.jpg', '.jpeg']),
    'image/gif': new Set(['.gif']),
    'image/webp': new Set(['.webp']),
}

export function safeRasterPreviewType(upstreamType: string, filename: string, bytes: Uint8Array) {
    const declared = upstreamType.split(';', 1)[0]?.trim().toLowerCase() || ''
    const extension = filename.toLowerCase().match(/\.[^.]+$/)?.[0] || ''
    const expected = Object.entries(RASTER_EXTENSIONS).find(([, extensions]) => extensions.has(extension))?.[0]
    if (!expected || (declared && declared !== expected && declared !== 'application/octet-stream') || !matchesRasterSignature(expected, bytes)) return null
    const dimensions = rasterDimensions(expected, bytes)
    if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0 || dimensions.width > 12000 || dimensions.height > 12000 || dimensions.width * dimensions.height > 24_000_000) return null
    // The upstream may label a real raster image as application/octet-stream
    // (or omit its type). Return the signature-verified image type so browsers
    // can render it without trusting an attachment-supplied MIME header.
    return expected
}

function rasterDimensions(type: string, bytes: Uint8Array) {
    if (type === 'image/png' && bytes.length >= 24) return { width: read32(bytes, 16), height: read32(bytes, 20) }
    if (type === 'image/gif' && bytes.length >= 10) return { width: bytes[6] | bytes[7] << 8, height: bytes[8] | bytes[9] << 8 }
    if (type === 'image/jpeg') {
        let offset = 2
        while (offset + 9 < bytes.length && offset < 1_000_000) {
            if (bytes[offset] !== 0xff) return null
            const marker = bytes[offset + 1]
            offset += 2
            if (marker === 0xd8 || marker === 0xd9 || marker >= 0xd0 && marker <= 0xd7) continue
            if (offset + 2 > bytes.length) return null
            const length = bytes[offset] << 8 | bytes[offset + 1]
            if (length < 2 || offset + length > bytes.length) return null
            if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
                return { height: bytes[offset + 3] << 8 | bytes[offset + 4], width: bytes[offset + 5] << 8 | bytes[offset + 6] }
            }
            offset += length
        }
    }
    if (type === 'image/webp' && bytes.length >= 30 && ascii(bytes, 12, 'VP8X')) {
        return { width: 1 + bytes[24] + (bytes[25] << 8) + (bytes[26] << 16), height: 1 + bytes[27] + (bytes[28] << 8) + (bytes[29] << 16) }
    }
    if (type === 'image/webp' && bytes.length >= 30 && ascii(bytes, 12, 'VP8 ')) {
        return { width: (bytes[26] | bytes[27] << 8) & 0x3fff, height: (bytes[28] | bytes[29] << 8) & 0x3fff }
    }
    if (type === 'image/webp' && bytes.length >= 25 && ascii(bytes, 12, 'VP8L') && bytes[20] === 0x2f) {
        return { width: 1 + bytes[21] + ((bytes[22] & 0x3f) << 8), height: 1 + ((bytes[22] & 0xc0) >> 6) + (bytes[23] << 2) + ((bytes[24] & 0x0f) << 10) }
    }
    return null
}

function read32(bytes: Uint8Array, offset: number) {
    return bytes[offset] * 0x1000000 + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]
}

export function blobResponsePolicy(upstreamType: string, filename: string, bytes: Uint8Array) {
    const declared = upstreamType.split(';', 1)[0]?.trim().toLowerCase() || ''
    const safeInline = INLINE_RASTER_TYPES.has(declared) && matchesRasterSignature(declared, bytes)
    const safePdf = matchesPdfSignature(bytes)
    const contentType = safeInline ? declared : safePdf ? 'application/pdf' : 'application/octet-stream'
    return {
        contentType,
        contentDisposition: `${safeInline ? 'inline' : 'attachment'}; ${contentDispositionFilename(filename)}`,
        contentSecurityPolicy: 'default-src \'none\'; sandbox',
        nosniff: 'nosniff',
    }
}

function matchesPdfSignature(bytes: Uint8Array) {
    const headerEnd = Math.min(bytes.length - PDF_SIGNATURE.length, 1024)
    for (let offset = 0; offset <= headerEnd; offset += 1) {
        if ([...PDF_SIGNATURE].every((char, index) => bytes[offset + index] === char.charCodeAt(0))) return true
    }
    return false
}

export function contentDispositionFilename(input: string) {
    // eslint-disable-next-line no-control-regex
    const cleaned = input.normalize('NFKC').replace(/[\\/\u0000-\u001f\u007f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 180) || 'attachment'
    const fallback = cleaned.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_') || 'attachment'
    const encoded = encodeURIComponent(cleaned).replace(/[!'()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
    return `filename="${fallback}"; filename*=UTF-8''${encoded}`
}

function matchesRasterSignature(type: string, bytes: Uint8Array) {
    if (type === 'image/png') return bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 'PNG') && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    if (type === 'image/gif') return bytes.length >= 6 && (ascii(bytes, 0, 'GIF87a') || ascii(bytes, 0, 'GIF89a'))
    if (type === 'image/webp') return bytes.length >= 12 && ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WEBP')
    return false
}

function ascii(bytes: Uint8Array, offset: number, value: string) {
    return [...value].every((char, index) => bytes[offset + index] === char.charCodeAt(0))
}
