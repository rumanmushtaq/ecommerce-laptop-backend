import { optionLabel } from './store-facets'
import { likePattern, lowStock, searchWords } from './store-sql'

describe('storefront helpers', () => {
  it('splits a search into at most 8 lower-case words', () => {
    expect(searchWords('  ROG   Strix\tG16 ')).toEqual(['rog', 'strix', 'g16'])
    expect(searchWords(undefined)).toEqual([])
    expect(searchWords('a b c d e f g h i j')).toHaveLength(8)
  })

  it('escapes LIKE wildcards', () => {
    expect(likePattern('100%_\\')).toBe('%100\\%\\_\\\\%')
  })

  it('shows exact stock only for 1–5', () => {
    expect([0, 1, 5, 6, -2].map(lowStock)).toEqual([null, 1, 5, null, null])
  })

  it('labels spec values', () => {
    expect(optionLabel('BOOLEAN', null, 'true')).toBe('Yes')
    expect(optionLabel('BOOLEAN', null, 'false')).toBe('No')
    expect(optionLabel('NUMBER', 'inch', '15.6')).toBe('15.6 inch')
    expect(optionLabel('NUMBER', null, '3')).toBe('3')
    expect(optionLabel('SELECT', 'GB', '32GB')).toBe('32GB')
  })
})
