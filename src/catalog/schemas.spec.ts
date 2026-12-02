import { categoryUpdateSchema, inventoryQuerySchema, productListQuerySchema, subcategoryUpdateSchema } from '../shared'

describe('shared catalog schemas (API-side checks)', () => {
  it('update schemas carry no defaults, so a PATCH never resets fields it leaves out', () => {
    expect(categoryUpdateSchema.parse({ name: 'Laptops' })).toEqual({ name: 'Laptops' })
    expect(subcategoryUpdateSchema.parse({ name: 'Gaming' })).toEqual({ name: 'Gaming' })
  })
  it('an emptied optional text stays a present key, so the API can clear it', () => {
    expect('description' in categoryUpdateSchema.parse({ description: '' })).toBe(true)
  })
  it('?lowStock=false means false (z.coerce.boolean would say true)', () => {
    for (const schema of [productListQuerySchema, inventoryQuerySchema]) {
      expect(schema.parse({ lowStock: 'false' }).lowStock).toBe(false)
      expect(schema.parse({ lowStock: '0' }).lowStock).toBe(false)
      expect(schema.parse({ lowStock: 'true' }).lowStock).toBe(true)
      expect(schema.parse({}).lowStock).toBeUndefined()
    }
  })
})
