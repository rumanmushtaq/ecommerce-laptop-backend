import { PERMISSIONS, ROLES, can, type Permission } from './roles'

describe('can', () => {
  it('lets the owner do everything', () => {
    for (const p of Object.keys(PERMISSIONS) as Permission[]) expect(can('OWNER', p)).toBe(true)
  })

  it('keeps team management owner-only', () => {
    for (const r of ROLES.filter((r) => r !== 'OWNER')) expect(can(r, 'team.manage')).toBe(false)
  })

  it('shows cost prices to the accountant but not the manager or staff', () => {
    expect(can('ACCOUNTANT', 'costs.view')).toBe(true)
    expect(can('MANAGER', 'costs.view')).toBe(false)
    expect(can('STAFF', 'costs.view')).toBe(false)
  })

  it('lets staff handle orders but not edit the catalog', () => {
    expect(can('STAFF', 'orders.edit')).toBe(true)
    expect(can('STAFF', 'catalog.view')).toBe(true)
    expect(can('STAFF', 'catalog.edit')).toBe(false)
    expect(can('STAFF', 'dashboard.view')).toBe(false)
  })

  it('lets managers adjust stock and handle purchasing, accountants purchase but not adjust', () => {
    expect(can('MANAGER', 'inventory.adjust')).toBe(true)
    expect(can('ACCOUNTANT', 'inventory.adjust')).toBe(false)
    expect(can('ACCOUNTANT', 'purchasing.manage')).toBe(true)
    expect(can('STAFF', 'purchasing.manage')).toBe(false)
  })
})
