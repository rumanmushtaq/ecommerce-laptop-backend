import { deriveSlug, firstFreeSlug, slugify } from './slug'

describe('slugify', () => {
  it('lower-cases and dashes words', () => {
    expect(slugify('Creative Pro')).toBe('creative-pro')
    expect(slugify('  ASUS ROG  Strix G16 (2024) ')).toBe('asus-rog-strix-g16-2024')
  })
  it('drops accents and symbols, never leaves edge or double dashes', () => {
    expect(slugify('Café — Ünïcode & Co.')).toBe('cafe-unicode-co')
    expect(slugify('--a--b--')).toBe('a-b')
  })
  it('is empty when nothing URL-safe is left (e.g. Urdu only)', () => {
    expect(slugify('لیپ ٹاپ')).toBe('')
    expect(slugify('!!!')).toBe('')
  })
  it('caps the length at 76 without a trailing dash', () => {
    const s = slugify('word '.repeat(40))
    expect(s.length).toBeLessThanOrEqual(76)
    expect(s.endsWith('-')).toBe(false)
  })
})

describe('firstFreeSlug / deriveSlug', () => {
  it('uses the base, then -2, -3 …', () => {
    expect(firstFreeSlug('gaming', [])).toBe('gaming')
    expect(firstFreeSlug('gaming', ['gaming'])).toBe('gaming-2')
    expect(firstFreeSlug('gaming', ['gaming', 'gaming-2', 'gaming-3'])).toBe('gaming-4')
    expect(firstFreeSlug('gaming', ['gaming-2'])).toBe('gaming')
  })
  it('falls back for names without Latin letters', async () => {
    expect(await deriveSlug('لیپ ٹاپ', 'category', async () => ['category'])).toBe('category-2')
  })
})
