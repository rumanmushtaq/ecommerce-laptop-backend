import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { Response } from 'supertest'
import type { Role } from '../src/shared'
import { createApp } from '../src/create-app'
import { PrismaService } from '../src/prisma/prisma.service'
import { hashPassword } from '../src/auth/password'

export const CSRF = { 'x-noctis-csrf': '1' } as const
export const PASSWORD = 'correct-horse-battery'

/** App with a high login limit so ordinary tests never hit the throttle. */
export async function startApp(loginLimit = 1000): Promise<{ app: INestApplication; db: PrismaService }> {
  const app = await createApp({ loginLimit })
  return { app, db: app.get(PrismaService) }
}

export async function resetDb(db: PrismaService): Promise<void> {
  await db.$executeRawUnsafe('TRUNCATE TABLE "AuditLog", "RefreshToken", "User" RESTART IDENTITY CASCADE')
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
