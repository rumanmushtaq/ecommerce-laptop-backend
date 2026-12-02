import { loginSchema } from './auth'
import { createUserSchema, updateUserSchema } from './users'

describe('auth and user schemas', () => {
  it('normalises the login email', () => {
    expect(loginSchema.parse({ email: '  Owner@Noctis.PK ', password: 'longenough' }).email).toBe('owner@noctis.pk')
  })

  it('rejects a short password and an unknown role', () => {
    const base = { name: 'Sara', email: 'sara@noctis.pk' }
    expect(createUserSchema.safeParse({ ...base, role: 'STAFF', password: 'short' }).success).toBe(false)
    expect(createUserSchema.safeParse({ ...base, role: 'ADMIN', password: 'longenough' }).success).toBe(false)
    expect(createUserSchema.safeParse({ ...base, role: 'STAFF', password: 'longenough' }).success).toBe(true)
  })

  it('needs at least one field to update', () => {
    expect(updateUserSchema.safeParse({}).success).toBe(false)
    expect(updateUserSchema.safeParse({ active: false }).success).toBe(true)
  })
})
