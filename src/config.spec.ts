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

describe('parseConfig HOST', () => {
  it('listens on every interface unless told otherwise, also when the host sets no NODE_ENV', () => {
    expect(parseConfig({ ...base, NODE_ENV: undefined }).HOST).toBe('0.0.0.0')
    expect(parseConfig({ ...base, NODE_ENV: 'production', HOST: '' }).HOST).toBe('0.0.0.0')
    expect(parseConfig({ ...base, HOST: '127.0.0.1' }).HOST).toBe('127.0.0.1')
  })
})
