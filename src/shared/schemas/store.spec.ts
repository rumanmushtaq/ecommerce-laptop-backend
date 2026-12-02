import { EMPTY_SHOP_FILTERS, decodeShopFilters, encodeShopFilters } from './store'

describe('shop filter URL format', () => {
  it('round-trips every filter', () => {
    const f = {
      ...EMPTY_SHOP_FILTERS,
      category: 'laptops',
      subcategory: 'gaming',
      brands: ['asus', 'apple'],
      minPrice: 10_000_000,
      maxPrice: 50_000_000,
      inStock: true,
      rating: 4,
      q: 'oled',
      sort: 'price_asc' as const,
      specs: { memory: { values: ['32GB', '16GB'] }, screen_size: { min: 14, max: 16 } },
    }
    const qs = encodeShopFilters(f).toString()
    expect(qs).toBe(
      'category=laptops&subcategory=gaming&brand=apple%2Casus&min=10000000&max=50000000&stock=1&rating=4&q=oled&sort=price_asc&f.memory=16GB%2C32GB&f.screen_size=14..16',
    )
    const back = decodeShopFilters(new URLSearchParams(qs))
    expect(back).toEqual({ ...f, brands: ['apple', 'asus'], specs: { memory: { values: ['16GB', '32GB'] }, screen_size: { min: 14, max: 16 } } })
  })

  it('leaves defaults out', () => {
    expect(encodeShopFilters(EMPTY_SHOP_FILTERS).toString()).toBe('')
  })

  it('drops malformed values instead of failing', () => {
    const f = decodeShopFilters({ category: 'Laptops!', brand: 'ok,../etc', min: 'abc', rating: '9', sort: 'random', 'f.BAD': 'x', 'f.ram': '' })
    expect(f).toEqual({ ...EMPTY_SHOP_FILTERS, brands: ['ok'] })
  })

  it('ignores a subcategory without a category and swaps a reversed price range', () => {
    const f = decodeShopFilters({ subcategory: 'gaming', min: '500', max: '100' })
    expect(f.subcategory).toBeUndefined()
    expect([f.minPrice, f.maxPrice]).toEqual([100, 500])
  })

  it('reads open-ended numeric ranges', () => {
    expect(decodeShopFilters({ 'f.screen_size': '15..' }).specs).toEqual({ screen_size: { min: 15, max: undefined } })
  })
})
