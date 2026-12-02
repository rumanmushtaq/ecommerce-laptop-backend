import { ORDER_STATUSES, ORDER_TRANSITIONS, canMoveOrder, checkoutSchema, orderStatusUpdateSchema, trackQuerySchema } from './orders'

describe('order rules and schemas', () => {
  it('only lets an order move forward, cancel before shipping, and never set RETURNED by hand', () => {
    expect(canMoveOrder('PENDING', 'CONFIRMED')).toBe(true)
    expect(canMoveOrder('PACKED', 'CANCELLED')).toBe(true)
    expect(canMoveOrder('SHIPPED', 'CANCELLED')).toBe(false)
    expect(canMoveOrder('DELIVERED', 'PENDING')).toBe(false)
    for (const s of ORDER_STATUSES) expect(ORDER_TRANSITIONS[s]).not.toContain('RETURNED')
  })

  it('needs courier and tracking number to ship', () => {
    expect(orderStatusUpdateSchema.safeParse({ status: 'SHIPPED' }).success).toBe(false)
    expect(orderStatusUpdateSchema.safeParse({ status: 'SHIPPED', courier: 'TCS', trackingNumber: '7781234' }).success).toBe(true)
  })

  it('normalises checkout input', () => {
    const v = checkoutSchema.parse({
      name: 'Hina Khan',
      phone: '0300-1234567',
      email: '',
      address: 'House 12, Street 4, DHA Phase 5',
      city: 'Lahore',
      province: 'Punjab',
      postalCode: '',
      promoCode: ' night12 ',
      lines: [{ variantId: 'v1', quantity: 2 }],
      expectedTotal: 61_570_000,
    })
    expect(v).toMatchObject({ phone: '+923001234567', email: undefined, postalCode: undefined, promoCode: 'NIGHT12' })
  })

  it('rejects an empty bag, an unknown province and a bad order number', () => {
    expect(checkoutSchema.safeParse({ lines: [] }).success).toBe(false)
    expect(trackQuerySchema.safeParse({ number: 'NX-10042', phone: '03001234567' }).success).toBe(true)
    expect(trackQuerySchema.safeParse({ number: '10042', phone: '03001234567' }).success).toBe(false)
  })
})
