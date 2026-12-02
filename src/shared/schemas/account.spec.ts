import { changePasswordSchema, customerRegisterSchema, phoneField } from './account'

describe('account schemas', () => {
  it('normalises Pakistani mobile numbers', () => {
    for (const v of ['0300 1234567', '0300-1234567', '+92 300 1234567', '923001234567', '3001234567'])
      expect(phoneField.parse(v)).toBe('+923001234567')
  })

  it('rejects landlines and short numbers', () => {
    for (const v of ['042 35761234', '0300123', '+1 555 123 4567']) expect(phoneField.safeParse(v).success).toBe(false)
  })

  it('validates registration', () => {
    const ok = customerRegisterSchema.parse({ name: 'Hina', email: ' Hina@Mail.com', phone: '0321 7654321', password: 'longenough' })
    expect(ok).toEqual({ name: 'Hina', email: 'hina@mail.com', phone: '+923217654321', password: 'longenough' })
  })

  it('refuses reusing the current password', () => {
    expect(changePasswordSchema.safeParse({ currentPassword: 'samesame1', newPassword: 'samesame1' }).success).toBe(false)
  })
})
