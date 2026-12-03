import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { Response } from 'supertest'
import type { Role } from '../src/shared'
import { createApp } from '../src/create-app'
import { PrismaService } from '../src/prisma/prisma.service'
import { hashPassword } from '../src/auth/password'
import { MailService } from '../src/mail/mail.service'
import type { MailMessage } from '../src/mail/mail.service'

export const CSRF = { 'x-noctis-csrf': '1' } as const
export const PASSWORD = 'correct-horse-battery'

/** App with high rate limits so ordinary tests never hit the throttle. */
export async function startApp(loginLimit = 1000, bagQuoteLimit = 1000): Promise<{ app: INestApplication; db: PrismaService }> {
  const app = await createApp({ loginLimit, bagQuoteLimit, checkoutLimit: 1000, trackLimit: 1000, cronLimit: 1000 })
  return { app, db: app.get(PrismaService) }
}

export async function resetDb(db: PrismaService): Promise<void> {
  await db.$executeRawUnsafe(
    'TRUNCATE TABLE "AuditLog", "RefreshToken", "AuthToken", "CustomerRefreshToken", "Customer", "User" RESTART IDENTITY CASCADE',
  )
}

export async function makeUser(
  db: PrismaService,
  data: { email: string; name?: string; role?: Role; active?: boolean; password?: string },
) {
  return db.user.create({
    data: {
      email: data.email,
      name: data.name ?? data.email.split('@')[0],
      role: data.role ?? 'STAFF',
      active: data.active ?? true,
      passwordHash: await hashPassword(data.password ?? PASSWORD),
    },
  })
}

/** Signs in through the real endpoint and returns a cookie-keeping agent. */
export async function signIn(app: INestApplication, email: string, password = PASSWORD) {
  const agent = request.agent(app.getHttpServer())
  const res = await agent.post('/auth/login').set(CSRF).send({ email, password })
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`)
  return agent
}

/** Parses Set-Cookie headers into { name: { value, attrs } }. */
export function setCookies(res: Response): Record<string, { value: string; attrs: string[] }> {
  const raw = res.headers['set-cookie'] as unknown as string[] | string | undefined
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: Record<string, { value: string; attrs: string[] }> = {}
  for (const line of list) {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim())
    const eq = pair.indexOf('=')
    out[pair.slice(0, eq)] = { value: decodeURIComponent(pair.slice(eq + 1)), attrs }
  }
  return out
}

/** The app's in-memory outbox (NODE_ENV=test). */
export function outbox(app: INestApplication): MailMessage[] {
  return app.get(MailService).outbox
}

/** Newest email to an address (fails the test if there is none). */
export function lastMailTo(app: INestApplication, to: string): MailMessage {
  const mail = app.get(MailService).lastTo(to)
  if (!mail) throw new Error(`no email was sent to ${to}`)
  return mail
}

/** The `?token=` of the link in an email, checked to start with `urlPrefix` in both text and HTML. */
export function linkToken(mail: MailMessage, urlPrefix: string): string {
  const escaped = urlPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = mail.text.match(new RegExp(`${escaped}\\?token=([A-Za-z0-9_-]+)`))
  if (!match) throw new Error(`no ${urlPrefix} link in: ${mail.text}`)
  if (!mail.html.includes(`${urlPrefix}?token=${match[1]}`)) throw new Error('HTML link differs from the text link')
  return match[1]
}

export const SHOPPER = { name: 'Hina Shopper', email: 'hina@mail.com', phone: '0300 1234567', password: PASSWORD } as const

/** Registers a shopper through the real endpoint and returns a cookie-keeping agent. */
export async function registerShopper(app: INestApplication, data: Partial<Record<keyof typeof SHOPPER, string>> = {}) {
  const agent = request.agent(app.getHttpServer())
  const res = await agent.post('/account/register').set(CSRF).send({ ...SHOPPER, ...data })
  if (res.status !== 201) throw new Error(`register failed: ${res.status} ${JSON.stringify(res.body)}`)
  return { agent, customer: res.body as { id: string; name: string; email: string; phone: string; emailVerified: boolean } }
}

/** Signs a shopper in through /account/login and returns a cookie-keeping agent. */
export async function signInShopper(app: INestApplication, email: string, password = PASSWORD) {
  const agent = request.agent(app.getHttpServer())
  const res = await agent.post('/account/login').set(CSRF).send({ email, password })
  if (res.status !== 200) throw new Error(`shopper login failed for ${email}: ${res.status} ${JSON.stringify(res.body)}`)
  return agent
}

// ---------- Catalog, inventory and purchasing ----------

type Agent = ReturnType<typeof request.agent>
export type TeamRole = 'owner' | 'manager' | 'accountant' | 'staff'
export type Team = Record<TeamRole, Agent> & { ids: Record<TeamRole, string> }

/** Empties every catalog, stock, purchasing and order table (and restarts the PO number sequence). */
export async function resetCatalog(db: PrismaService): Promise<void> {
  await db.$executeRawUnsafe(
    `TRUNCATE TABLE "ReturnItem", "ReturnRequest", "OrderEvent", "OrderItem", "Order", "PurchaseOrderItem", "PurchaseOrder",
     "Supplier", "StockMovement", "ProductImage", "ProductAttributeValue", "Variant", "Product", "Attribute", "Subcategory",
     "Category", "Brand" RESTART IDENTITY CASCADE`,
  )
}

/** One signed-in agent per role (owner, manager, accountant, staff). Call after resetDb. */
export async function makeTeam(app: INestApplication, db: PrismaService): Promise<Team> {
  const roles: [TeamRole, Role][] = [
    ['owner', 'OWNER'],
    ['manager', 'MANAGER'],
    ['accountant', 'ACCOUNTANT'],
    ['staff', 'STAFF'],
  ]
  const team = { ids: {} } as Team
  for (const [key, role] of roles) {
    const user = await makeUser(db, { email: `${key}@noctis.pk`, name: `${key[0].toUpperCase()}${key.slice(1)} User`, role })
    team.ids[key] = user.id
    team[key] = await signIn(app, `${key}@noctis.pk`)
  }
  return team
}

export interface CatalogFixture {
  laptops: string
  gaming: string
  business: string
  monitors: string
  monitorSub: string
  asus: string
  dell: string
  attr: { ram: string; screen: string; backlit: string; cpu: string; panel: string }
}

/** Two categories with subcategories, attributes of every type, and two brands — straight into the database. */
export async function makeCatalog(db: PrismaService): Promise<CatalogFixture> {
  const laptops = await db.category.create({ data: { name: 'Laptops', slug: 'laptops', sortOrder: 0 } })
  const monitors = await db.category.create({ data: { name: 'Monitors', slug: 'monitors', sortOrder: 1 } })
  const gaming = await db.subcategory.create({ data: { categoryId: laptops.id, name: 'Gaming', slug: 'gaming', sortOrder: 0 } })
  const business = await db.subcategory.create({ data: { categoryId: laptops.id, name: 'Business', slug: 'business', sortOrder: 1 } })
  const monitorSub = await db.subcategory.create({ data: { categoryId: monitors.id, name: 'Monitors', slug: 'monitors' } })
  const asus = await db.brand.create({ data: { name: 'Asus', slug: 'asus' } })
  const dell = await db.brand.create({ data: { name: 'Dell', slug: 'dell' } })
  const attr = (categoryId: string, key: string, name: string, type: 'TEXT' | 'NUMBER' | 'SELECT' | 'BOOLEAN', extra = {}) =>
    db.attribute.create({ data: { categoryId, key, name, type, ...extra } })
  const ram = await attr(laptops.id, 'ram', 'Memory', 'SELECT', { options: ['16GB', '32GB', '64GB'], unit: 'GB', sortOrder: 0 })
  const screen = await attr(laptops.id, 'screen', 'Screen', 'NUMBER', { unit: 'inch', sortOrder: 1 })
  const backlit = await attr(laptops.id, 'backlit', 'Backlit keys', 'BOOLEAN', { sortOrder: 2 })
  const cpu = await attr(laptops.id, 'cpu', 'Processor', 'TEXT', { sortOrder: 3 })
  const panel = await attr(monitors.id, 'panel', 'Panel', 'SELECT', { options: ['IPS', 'OLED'] })
  return {
    laptops: laptops.id,
    gaming: gaming.id,
    business: business.id,
    monitors: monitors.id,
    monitorSub: monitorSub.id,
    asus: asus.id,
    dell: dell.id,
    attr: { ram: ram.id, screen: screen.id, backlit: backlit.id, cpu: cpu.id, panel: panel.id },
  }
}

let skuCounter = 0
/** A valid productSchema body for the fixture's Gaming subcategory; override anything. */
export function productBody(c: CatalogFixture, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  skuCounter++
  return {
    subcategoryId: c.gaming,
    brandId: c.asus,
    name: `Strix G${skuCounter}`,
    blurb: 'A fast gaming laptop with a bright screen.',
    status: 'DRAFT',
    attributes: [],
    images: [],
    variants: [{ sku: `STRIX-${skuCounter}-A`, name: 'Base', options: { color: 'Black' }, price: 300_000_00, costPrice: 250_000_00 }],
    ...overrides,
  }
}

/** Creates a product through the API as `agent` and returns its ProductDetail. */
export async function createProduct(agent: Agent, body: Record<string, unknown>) {
  const res = await agent.post('/products').set(CSRF).send(body)
  if (res.status !== 201) throw new Error(`product create failed: ${res.status} ${JSON.stringify(res.body)}`)
  return res.body as { id: string; slug: string; variants: { id: string; sku: string; stock: number; costPrice?: number }[] }
}

/** Smallest valid PNG (1×1 transparent). */
export const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
)
