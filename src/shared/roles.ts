export const ROLES = ['OWNER', 'MANAGER', 'ACCOUNTANT', 'STAFF'] as const
export type Role = (typeof ROLES)[number]

export const ROLE_LABELS: Record<Role, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  ACCOUNTANT: 'Accountant',
  STAFF: 'Staff',
}

/** Which roles may do what. Mirrors the permission table in the platform spec. */
export const PERMISSIONS = {
  'dashboard.view': ['OWNER', 'MANAGER', 'ACCOUNTANT'],
  'catalog.view': ['OWNER', 'MANAGER', 'ACCOUNTANT', 'STAFF'],
  'catalog.edit': ['OWNER', 'MANAGER'],
  'inventory.adjust': ['OWNER', 'MANAGER'],
  /** Suppliers and purchase orders, including the unit costs on them */
  'purchasing.manage': ['OWNER', 'MANAGER', 'ACCOUNTANT'],
  'orders.view': ['OWNER', 'MANAGER', 'ACCOUNTANT', 'STAFF'],
  'orders.edit': ['OWNER', 'MANAGER', 'STAFF'],
  'customers.view': ['OWNER', 'MANAGER', 'ACCOUNTANT', 'STAFF'],
  'discounts.edit': ['OWNER', 'MANAGER'],
  'content.edit': ['OWNER', 'MANAGER'],
  'expenses.view': ['OWNER', 'ACCOUNTANT'],
  'expenses.edit': ['OWNER', 'ACCOUNTANT'],
  'reports.profit': ['OWNER', 'ACCOUNTANT'],
  'costs.view': ['OWNER', 'ACCOUNTANT'],
  'team.manage': ['OWNER'],
} as const satisfies Record<string, readonly Role[]>

export type Permission = keyof typeof PERMISSIONS

export function can(role: Role, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly Role[]).includes(role)
}
