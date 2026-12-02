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

/** App with a high login limit so ordinary tests never hit the throttle. */
export async function startApp(loginLimit = 1000): Promise<{ app: INestApplication; db: PrismaService }> {
  const app = await createApp({ loginLimit })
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
