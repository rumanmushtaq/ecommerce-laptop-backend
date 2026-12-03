import { bearerMatches } from './expenses.controller'

describe('bearerMatches (cron secret)', () => {
  const secret = 'a-long-enough-cron-secret'

  it('accepts exactly "Bearer <secret>"', () => {
    expect(bearerMatches(`Bearer ${secret}`, secret)).toBe(true)
  })

  it('rejects a missing, wrong, differently-cased or padded header', () => {
    expect(bearerMatches(undefined, secret)).toBe(false)
    expect(bearerMatches('', secret)).toBe(false)
    expect(bearerMatches(`Bearer ${secret}x`, secret)).toBe(false)
    expect(bearerMatches(`bearer ${secret}`, secret)).toBe(false)
    expect(bearerMatches(secret, secret)).toBe(false)
    expect(bearerMatches(`Bearer  ${secret}`, secret)).toBe(false)
  })

  it('rejects everything when no secret is configured', () => {
    expect(bearerMatches('Bearer ', undefined)).toBe(false)
    expect(bearerMatches('Bearer undefined', undefined)).toBe(false)
    expect(bearerMatches('Bearer ', '')).toBe(false)
  })
})
