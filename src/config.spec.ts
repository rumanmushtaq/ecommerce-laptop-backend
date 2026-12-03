import { parseConfig } from './config'

const base = { DATABASE_URL: 'postgresql://x', JWT_SECRET: 'x'.repeat(32) }

describe('parseConfig TRUST_PROXY', () => {
  it('is off by default, so a spoofed X-Forwarded-For cannot dodge rate limits locally', () => {
    expect(parseConfig(base).TRUST_PROXY).toBe(false)
  })
  it('turns on by itself on Vercel', () => {
    expect(parseConfig({ ...base, VERCEL: '1' }).TRUST_PROXY).toBe(true)
  })
  it('follows an explicit value either way', () => {
    expect(parseConfig({ ...base, TRUST_PROXY: 'true' }).TRUST_PROXY).toBe(true)
    expect(parseConfig({ ...base, TRUST_PROXY: 'false', VERCEL: '1' }).TRUST_PROXY).toBe(false)
  })
})
