import { createHash } from 'node:crypto'
import { cloudinarySignature } from './cloudinary'
import { detectImageType } from './image-type'

/** Smallest valid PNG (1×1 transparent). */
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)

describe('cloudinarySignature', () => {
  it('matches the worked example in the Cloudinary docs', () => {
    expect(
      cloudinarySignature({ timestamp: 1315060510, public_id: 'sample_image', eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop' }, 'abcd'),
    ).toBe('bfd09f95f331f558cbd1320e67aa8d488770583e')
  })
  it('sorts params by name and appends the secret', () => {
    const expected = createHash('sha1').update('folder=products&timestamp=1700000000secret').digest('hex')
    expect(cloudinarySignature({ timestamp: 1700000000, folder: 'products' }, 'secret')).toBe(expected)
  })
})

describe('detectImageType', () => {
  it('recognises PNG, JPEG, WebP and AVIF by their bytes', () => {
    expect(detectImageType(TINY_PNG)).toEqual({ ext: 'png', mime: 'image/png' })
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]))?.ext).toBe('jpg')
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')])
    expect(detectImageType(webp)?.ext).toBe('webp')
    const avif = Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif'), Buffer.from([0, 0, 0, 0]), Buffer.from('avifmif1miaf')])
    expect(detectImageType(avif)?.ext).toBe('avif')
    const avifCompat = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmif1'), Buffer.from([0, 0, 0, 0]), Buffer.from('miafavif')])
    expect(detectImageType(avifCompat)?.ext).toBe('avif')
  })
  it('rejects text, other formats, HEIC and tiny buffers', () => {
    expect(detectImageType(Buffer.from('just some text pretending to be a png'))).toBeNull()
    expect(detectImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull()
    expect(detectImageType(Buffer.from('GIF89a......'))).toBeNull()
    const heic = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.from([0, 0, 0, 0]), Buffer.from('mif1heic')])
    expect(detectImageType(heic)).toBeNull()
    expect(detectImageType(Buffer.from([0x89, 0x50]))).toBeNull()
  })
})
