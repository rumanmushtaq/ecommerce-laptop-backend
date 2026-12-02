import { addressHint, claimedByItem, insideReturnWindow, phoneDigits, pktDayStart, trackUrl } from './order-common'
import { OrderMailer } from './order-mailer'
import { discountFor, promoProblem } from '../checkout/checkout.service'
import { orderPlacedEmail, orderStatusEmail, returnUpdateEmail } from '../mail/order-templates'
import type { MailService } from '../mail/mail.service'
import type { PrismaService } from '../prisma/prisma.service'

describe('order helpers', () => {
  it('shortens addresses without cutting a word', () => {
    expect(addressHint('House 12, Street 4, DHA Phase 5')).toBe('House 12, Street …')
    expect(addressHint('Flat 3, Gulberg III Main Boulevard')).toBe('Flat 3, Gulberg …')
    expect(addressHint('Plot 7 Model Town')).toBe('Plot 7 …')
  })

  it('reads phone searches in any format', () => {
    expect(phoneDigits('0300-1234567')).toBe('3001234567')
    expect(phoneDigits('+92 300 1234567')).toBe('3001234567')
    expect(phoneDigits('1234')).toBe('1234')
    expect(phoneDigits('NX-10001')).toBeUndefined()
    expect(phoneDigits('12')).toBeUndefined()
  })

  it('counts the return window from delivery', () => {
    const now = new Date('2026-12-31T00:00:00Z')
    const day = 86_400_000
    expect(insideReturnWindow({ status: 'DELIVERED', deliveredAt: new Date(now.getTime() - 30 * day) }, now)).toBe(true)
    expect(insideReturnWindow({ status: 'DELIVERED', deliveredAt: new Date(now.getTime() - 30 * day - 1) }, now)).toBe(false)
    expect(insideReturnWindow({ status: 'SHIPPED', deliveredAt: null }, now)).toBe(false)
    expect(insideReturnWindow({ status: 'RETURNED', deliveredAt: now }, now)).toBe(false)
  })

  it('counts claimed units from live returns only', () => {
    const claimed = claimedByItem([
      { status: 'REQUESTED', items: [{ orderItemId: 'a', quantity: 1 }] },
      { status: 'REJECTED', items: [{ orderItemId: 'a', quantity: 5 }] },
      { status: 'REFUNDED', items: [{ orderItemId: 'a', quantity: 2 }, { orderItemId: 'b', quantity: 1 }] },
    ])
    expect(Object.fromEntries(claimed)).toEqual({ a: 3, b: 1 })
  })

  it('uses Pakistan days for date filters and builds the tracking link', () => {
    expect(pktDayStart('2026-11-02').toISOString()).toBe('2026-11-01T19:00:00.000Z')
    expect(pktDayStart('2026-11-02', 1).toISOString()).toBe('2026-11-02T19:00:00.000Z')
    expect(trackUrl('NX-10001', '+923001234567')).toBe('http://localhost:5188/track?number=NX-10001&phone=%2B923001234567')
  })
})

describe('promo rules', () => {
  const code = { id: 'd', code: 'X', type: 'PERCENT' as const, value: 15, minSubtotal: 0, maxUses: null, usedCount: 0, startsAt: null, endsAt: null, active: true, createdAt: new Date() }
  it('floors percentages and caps fixed amounts', () => {
    expect(discountFor(code, 999)).toBe(149)
    expect(discountFor({ type: 'FIXED', value: 5000 }, 3000)).toBe(3000)
  })
  it('says why a code cannot be used, unlimited codes never run out', () => {
    expect(promoProblem(code, 100)).toBeNull()
    expect(promoProblem({ ...code, usedCount: 10_000 }, 100)).toBeNull()
    expect(promoProblem({ ...code, maxUses: 2, usedCount: 2 }, 100)).toContain('fully used')
    expect(promoProblem({ ...code, active: false, endsAt: new Date(0) }, 100)).toContain('no longer active')
  })
})

describe('order emails', () => {
  const order = {
    number: 'NX-10001',
    name: 'Hina <b>Khan</b>',
    trackUrl: 'http://localhost:5188/track?number=NX-10001&phone=%2B923001234567',
    items: [{ productName: 'Strix "Scar" 16', variantName: '32GB', quantity: 1, lineTotal: 600_000_00 }],
    subtotal: 600_000_00,
    discount: 10_000_00,
    shippingFee: 0,
    total: 590_000_00,
    shipTo: { address: 'House 12', city: 'Lahore', province: 'Punjab' },
  }
  it('escapes HTML and carries the tracking link in both versions', () => {
    for (const e of [
      orderPlacedEmail(order),
      orderStatusEmail('SHIPPED', order, { courier: 'TCS', trackingNumber: '<x>' }),
      returnUpdateEmail('REFUNDED', order, { amount: 100_00, note: 'a & b' }),
    ]) {
      expect(e.text).toContain(order.trackUrl)
      expect(e.html).toContain(order.trackUrl.replace(/&/g, '&amp;'))
      expect(e.html).not.toContain('<b>Khan</b>')
      expect(e.html).not.toContain('<x>')
    }
    expect(orderPlacedEmail(order).text).toContain('Discount: -Rs 10,000')
  })

  it('never throws when the order cannot be read or mail fails', async () => {
    const db = { order: { findUnique: jest.fn().mockRejectedValue(new Error('db down')) } } as unknown as PrismaService
    const mail = { send: jest.fn() } as unknown as MailService
    const errors = jest.spyOn(require('@nestjs/common').Logger.prototype, 'error').mockImplementation(() => undefined)
    await expect(new OrderMailer(db, mail).placed('x')).resolves.toBeUndefined()
    expect(mail.send).not.toHaveBeenCalled()
    errors.mockRestore()
  })
})
