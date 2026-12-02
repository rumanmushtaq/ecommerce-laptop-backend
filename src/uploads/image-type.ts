export interface ImageType {
  ext: 'jpg' | 'png' | 'webp' | 'avif'
  mime: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/avif'
}

export const MIME_BY_EXT: Record<ImageType['ext'], ImageType['mime']> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

function ascii(buf: Buffer, start: number, end: number): string {
  return buf.subarray(start, end).toString('latin1')
}

/**
 * JPEG / PNG / WebP / AVIF by magic bytes, ignoring the file name and the browser's content type
 * (a text file renamed .png is rejected). Null for anything else.
 */
export function detectImageType(buf: Buffer): ImageType | null {
  if (buf.length < 12) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' }
  if (PNG.every((b, i) => buf[i] === b)) return { ext: 'png', mime: 'image/png' }
  if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return { ext: 'webp', mime: 'image/webp' }
  if (ascii(buf, 4, 8) === 'ftyp') {
    // ISO-BMFF: major brand at 8..12, compatible brands from 16 to the end of the ftyp box
    const boxSize = Math.min(buf.readUInt32BE(0), buf.length, 64)
    const brands = [ascii(buf, 8, 12)]
    for (let i = 16; i + 4 <= boxSize; i += 4) brands.push(ascii(buf, i, i + 4))
    if (brands.includes('avif') || brands.includes('avis')) return { ext: 'avif', mime: 'image/avif' }
  }
  return null
}
