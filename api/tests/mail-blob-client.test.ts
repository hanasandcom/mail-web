import { describe, expect, it } from 'bun:test'
import { mailBlobPath } from '../../src/utils/mail/client.blob'

describe('Mail attachment paths', () => {
    it.each(['image.png', 'camera.JPG', 'portrait.jpeg', 'animation.gif', 'modern.webp'])(
        'routes raster image %s through the safe preview endpoint', name => {
            expect(mailBlobPath('eirikhanasand', 'blob/1', name)).toBe(
                `/mail/image-preview/eirikhanasand/blob%2F1/${encodeURIComponent(name)}`,
            )
        },
    )

    it.each(['document.pdf', 'drawing.svg', 'script.png.html'])('keeps %s on the inert attachment endpoint', name => {
        expect(mailBlobPath('eirikhanasand', 'blob-1', name)).toBe(
            `/mail/blob/eirikhanasand/blob-1/${encodeURIComponent(name)}`,
        )
    })
})
