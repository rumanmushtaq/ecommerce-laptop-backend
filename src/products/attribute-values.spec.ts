import { parseAttributeValue } from './attribute-values'

describe('parseAttributeValue', () => {
  const ram = { type: 'SELECT' as const, options: ['16GB', '32GB', '1TB'], unit: 'GB' }

  it('SELECT: accepts an option in any case and stores its spelling, with a size number', () => {
    expect(parseAttributeValue(ram, ' 32gb ')).toEqual({ ok: true, value: '32GB', numberValue: 32 })
    expect(parseAttributeValue(ram, '1tb')).toEqual({ ok: true, value: '1TB', numberValue: 1024 })
  })
  it('SELECT: rejects anything that is not an option', () => {
    const r = parseAttributeValue(ram, '64GB')
    expect(r).toEqual({ ok: false, message: expect.stringContaining('16GB, 32GB') })
  })
  it('NUMBER: needs a plain number and stores numberValue', () => {
    const screen = { type: 'NUMBER' as const, options: [], unit: 'inch' }
    expect(parseAttributeValue(screen, '15.6')).toEqual({ ok: true, value: '15.6', numberValue: 15.6 })
    expect(parseAttributeValue(screen, '1,200')).toEqual({ ok: true, value: '1,200', numberValue: 1200 })
    expect(parseAttributeValue(screen, '-3')).toMatchObject({ ok: true, numberValue: -3 })
    for (const bad of ['fifteen', '15.6 inch', '1e3', 'NaN', '', '.5']) expect(parseAttributeValue(screen, bad).ok).toBe(false)
  })
  it('BOOLEAN: yes/no/true/false → "true"/"false"', () => {
    const b = { type: 'BOOLEAN' as const, options: [], unit: null }
    expect(parseAttributeValue(b, 'Yes')).toEqual({ ok: true, value: 'true', numberValue: null })
    expect(parseAttributeValue(b, 'false')).toEqual({ ok: true, value: 'false', numberValue: null })
    expect(parseAttributeValue(b, 'maybe').ok).toBe(false)
  })
  it('TEXT: anything; a number only when the attribute has a unit', () => {
    expect(parseAttributeValue({ type: 'TEXT', options: [], unit: null }, 'Intel Core i9')).toEqual({
      ok: true,
      value: 'Intel Core i9',
      numberValue: null,
    })
    expect(parseAttributeValue({ type: 'TEXT', options: [], unit: 'Hz' }, '240Hz')).toMatchObject({ numberValue: 240 })
  })
})
