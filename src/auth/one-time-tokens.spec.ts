import { consumeAuthToken, findLiveAuthToken, issueAuthToken, tokenLink } from './one-time-tokens'
import { RESET_TTL_SECONDS, VERIFY_TTL_SECONDS, hashToken } from './tokens'

function fakeDb(row: object | null = null, updated = 1) {
  return {
    authToken: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: updated }),
      create: jest.fn(),
    },
  }
}

const live = (over: object = {}) => ({
  id: 't1',
  purpose: 'RESET_PASSWORD',
  tokenHash: 'h',
  userId: 'u1',
  customerId: null,
  expiresAt: new Date(Date.now() + 60_000),
  usedAt: null,
  createdAt: new Date(),
  ...over,
})

describe('one-time token lifetimes', () => {
  it('reset links last 30 minutes, verification links 48 hours', () => {
    expect(RESET_TTL_SECONDS).toBe(30 * 60)
    expect(VERIFY_TTL_SECONDS).toBe(48 * 60 * 60)
  })
})

describe('issueAuthToken', () => {
  it('stores only the SHA-256 of a 32-byte base64url token, with its expiry', async () => {
    const db = fakeDb()
    const before = Date.now()
    const raw = await issueAuthToken(db as never, 'RESET_PASSWORD', { userId: 'u1' }, RESET_TTL_SECONDS)
    expect(raw).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const data = db.authToken.create.mock.calls[0][0].data
    expect(data).toMatchObject({ purpose: 'RESET_PASSWORD', userId: 'u1', tokenHash: hashToken(raw) })
    expect(data).not.toHaveProperty('customerId')
    expect(data.expiresAt.getTime() - data.createdAt.getTime()).toBe(RESET_TTL_SECONDS * 1000)
    expect(data.createdAt.getTime()).toBeGreaterThanOrEqual(before)
  })

  it('retires earlier unused tokens of the same purpose and owner', async () => {
    const db = fakeDb()
    await issueAuthToken(db as never, 'VERIFY_EMAIL', { customerId: 'c1' }, VERIFY_TTL_SECONDS)
    expect(db.authToken.updateMany).toHaveBeenCalledWith({
      where: { customerId: 'c1', purpose: 'VERIFY_EMAIL', usedAt: null },
      data: { usedAt: expect.any(Date) },
    })
  })
})

describe('consumeAuthToken', () => {
  const code = async (p: Promise<unknown>) => ((await p.catch((e) => e)) as { getResponse(): { code: string } }).getResponse().code

  it('returns the row and marks it used', async () => {
    const db = fakeDb(live())
    const row = await consumeAuthToken(db as never, 'RESET_PASSWORD', 'user', 'raw-token')
    expect(row.id).toBe('t1')
    expect(db.authToken.findUnique).toHaveBeenCalledWith({ where: { tokenHash: hashToken('raw-token') } })
    expect(db.authToken.updateMany).toHaveBeenCalledWith({ where: { id: 't1', usedAt: null }, data: { usedAt: expect.any(Date) } })
  })

  it.each([
    ['unknown', null],
    ['used', live({ usedAt: new Date() })],
    ['expired', live({ expiresAt: new Date(Date.now() - 1) })],
    ['of another purpose', live({ purpose: 'VERIFY_EMAIL' })],
    ["of a shopper (admin endpoint)", live({ userId: null, customerId: 'c1' })],
  ])('rejects a token that is %s with 400 INVALID_TOKEN', async (_label, row) => {
    const db = fakeDb(row)
    expect(await code(consumeAuthToken(db as never, 'RESET_PASSWORD', 'user', 'raw-token'))).toBe('INVALID_TOKEN')
    expect(db.authToken.updateMany).not.toHaveBeenCalled()
  })

  it('rejects an admin token on a shopper endpoint', async () => {
    expect(await code(findLiveAuthToken(fakeDb(live()) as never, 'RESET_PASSWORD', 'customer', 'raw'))).toBe('INVALID_TOKEN')
  })

  it('loses a race cleanly: a token used in between is INVALID_TOKEN', async () => {
    expect(await code(consumeAuthToken(fakeDb(live(), 0) as never, 'RESET_PASSWORD', 'user', 'raw'))).toBe('INVALID_TOKEN')
  })
})

describe('tokenLink', () => {
  it('joins origin, path and token, ignoring a trailing slash', () => {
    expect(tokenLink('http://localhost:5190/', '/reset-password', 'abc_-1')).toBe('http://localhost:5190/reset-password?token=abc_-1')
  })
})
