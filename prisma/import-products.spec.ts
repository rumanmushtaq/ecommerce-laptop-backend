import { productSchema, toPaisa } from '../src/shared'
import { readSheet, statusFor } from './import-products'

const sheet = readSheet()

describe('product sheet', () => {
  it('has one row per product code', () => {
    expect(sheet.products).toHaveLength(908)
    expect(new Set(sheet.products.map((p) => p.code)).size).toBe(908)
  })

  it('puts every product in a category that exists', () => {
    const known = new Set(sheet.categories.flatMap((c) => c.subcategories.map((s) => `${c.slug}/${s.slug}`)))
    expect(sheet.products.filter((p) => !known.has(`${p.category}/${p.subcategory}`))).toEqual([])
  })

  it('passes the same rules as a product saved in the admin', () => {
    const problems = sheet.products
      .filter((p) => p.price !== null)
      .flatMap((p) => {
        const r = productSchema.safeParse({
          subcategoryId: 'x',
          brandId: 'x',
          name: p.name,
          blurb: p.blurb,
          description: p.description ?? undefined,
          status: statusFor(p),
          images: p.images.map((url) => ({ url, alt: p.name })),
          variants: [{ sku: p.code, name: 'Standard', options: {}, price: toPaisa(p.price!) }],
        })
        return r.success ? [] : [`${p.code}: ${r.error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}`]
      })
    expect(problems).toEqual([])
  })

  it('hides products without a price, without a photo, or held for a check', () => {
    const base = sheet.products.find((p) => !p.hold && p.images.length > 0)!
    expect(statusFor(base)).toBe('ACTIVE')
    expect(statusFor({ ...base, price: null })).toBe('DRAFT')
    expect(statusFor({ ...base, images: [] })).toBe('DRAFT')
    expect(statusFor({ ...base, hold: 'check' })).toBe('DRAFT')
  })

  it('has no working notes left in the text shoppers read', () => {
    const notes = /truncat|\bflag(ged)?:|\bsic\b|product \d+\b|\bon site\b|inconsisten|transcri|not invented|computerzone/i
    expect(sheet.products.filter((p) => notes.test(`${p.name} ${p.blurb} ${p.description ?? ''}`)).map((p) => p.code)).toEqual([])
  })
})
