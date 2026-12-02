import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, PASSWORD, makeUser, resetDb, setCookies, signIn, startApp } from './helpers'

type TestAgent = ReturnType<typeof request.agent>

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

describe('users (team)', () => {
  let app: INestApplication
  let db: PrismaService
  let owner: TestAgent
  let ownerId: string
  const http = () => request(app.getHttpServer())

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    ownerId = (await makeUser(db, { email: 'owner@noctis.pk', name: 'Ayesha Owner', role: 'OWNER' })).id
    await makeUser(db, { email: 'staff@noctis.pk', name: 'Bilal Staff', role: 'STAFF' })
    await makeUser(db, { email: 'manager@noctis.pk', name: 'Hina Manager', role: 'MANAGER' })
    await makeUser(db, { email: 'accounts@noctis.pk', name: 'Kamran Accounts', role: 'ACCOUNTANT' })
    owner = await signIn(app, 'owner@noctis.pk')
  })
  afterAll(async () => {
    await app.close()
  })

  describe('GET /users', () => {
    it('lists team members as TeamMember objects', async () => {
      const res = await owner.get('/users')
      expect(res.status).toBe(200)
      expect(res.body.items).toHaveLength(4)
      const me = res.body.items.find((m: { email: string }) => m.email === 'owner@noctis.pk')
      expect(Object.keys(me).sort()).toEqual(['active', 'createdAt', 'email', 'id', 'lastLoginAt', 'name', 'role'])
      expect(me).toMatchObject({ id: ownerId, name: 'Ayesha Owner', role: 'OWNER', active: true })
      expect(me.createdAt).toMatch(ISO)
      expect(me.lastLoginAt).toMatch(ISO)
      const staff = res.body.items.find((m: { email: string }) => m.email === 'staff@noctis.pk')
      expect(staff.lastLoginAt).toBeNull()
    })

    it('is owner only: 403 FORBIDDEN for every other role, 401 when signed out', async () => {
      for (const email of ['staff@noctis.pk', 'manager@noctis.pk', 'accounts@noctis.pk']) {
        const agent = await signIn(app, email)
        const res = await agent.get('/users')
        expect(res.status).toBe(403)
        expect(res.body).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' })
      }
      const anon = await http().get('/users')
      expect(anon.status).toBe(401)
      expect(anon.body.code).toBe('UNAUTHENTICATED')
    })
  })

  describe('POST /users', () => {
    it('creates a member who can then sign in, and writes an audit row', async () => {
      const res = await owner
        .post('/users')
        .set(CSRF)
        .send({ name: '  Sara Khan ', email: 'Sara@Noctis.pk', role: 'STAFF', password: 'sara-password-1' })
      expect(res.status).toBe(201)
      expect(res.body).toMatchObject({ name: 'Sara Khan', email: 'sara@noctis.pk', role: 'STAFF', active: true, lastLoginAt: null })
      expect(res.body.createdAt).toMatch(ISO)
      expect(res.body).not.toHaveProperty('passwordHash')

      await signIn(app, 'sara@noctis.pk', 'sara-password-1')

      const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'user.create', entityId: res.body.id } })
      expect(audit).toMatchObject({ entity: 'User', userId: ownerId })
      expect(JSON.stringify(audit.data)).not.toContain('sara-password-1')
    })

    it('answers a duplicate email with 409 EMAIL_TAKEN', async () => {
      const res = await owner
        .post('/users')
        .set(CSRF)
        .send({ name: 'Copy Cat', email: 'STAFF@noctis.pk', role: 'STAFF', password: 'long-enough-1' })
      expect(res.status).toBe(409)
      expect(res.body).toMatchObject({ statusCode: 409, code: 'EMAIL_TAKEN' })
      expect(res.body.fields).toHaveProperty('email')
    })

    it('validates the body', async () => {
      const res = await owner.post('/users').set(CSRF).send({ name: 'X', email: 'x@noctis.pk', role: 'ADMIN', password: 'short' })
      expect(res.status).toBe(400)
      expect(res.body.code).toBe('VALIDATION')
      expect(Object.keys(res.body.fields).sort()).toEqual(['name', 'password', 'role'])
    })

    it('is owner only and needs CSRF', async () => {
      const manager = await signIn(app, 'manager@noctis.pk')
      const body = { name: 'Nope', email: 'nope@noctis.pk', role: 'STAFF', password: 'long-enough-1' }
      expect((await manager.post('/users').set(CSRF).send(body)).status).toBe(403)
      const noCsrf = await owner.post('/users').send(body)
      expect(noCsrf.status).toBe(403)
      expect(noCsrf.body.code).toBe('CSRF')
      expect(await db.user.count({ where: { email: 'nope@noctis.pk' } })).toBe(0)
    })
  })

  describe('PATCH /users/:id', () => {
    const idOf = async (email: string) => (await db.user.findUniqueOrThrow({ where: { email } })).id

    it('updates name and role and writes an audit row', async () => {
      const id = await idOf('manager@noctis.pk')
      const res = await owner.patch(`/users/${id}`).set(CSRF).send({ name: 'Hina Lead', role: 'ACCOUNTANT' })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ id, name: 'Hina Lead', role: 'ACCOUNTANT', email: 'manager@noctis.pk' })
      const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'user.update', entityId: id } })
      expect(audit).toMatchObject({ entity: 'User', userId: ownerId })
    })

    it('changes a password: hashed, new one works, old one does not', async () => {
      const id = await idOf('accounts@noctis.pk')
      const res = await owner.patch(`/users/${id}`).set(CSRF).send({ password: 'brand-new-password' })
      expect(res.status).toBe(200)
      const row = await db.user.findUniqueOrThrow({ where: { id } })
      expect(row.passwordHash).toMatch(/^\$argon2id\$/)
      await signIn(app, 'accounts@noctis.pk', 'brand-new-password')
      const old = await http().post('/auth/login').set(CSRF).send({ email: 'accounts@noctis.pk', password: PASSWORD })
      expect(old.status).toBe(401)
      const audit = await db.auditLog.findMany({ where: { action: 'user.update', entityId: id } })
      expect(JSON.stringify(audit.map((a) => a.data))).not.toContain('brand-new-password')
    })

    it('disabling a user revokes their refresh tokens so refresh fails', async () => {
      await makeUser(db, { email: 'temp@noctis.pk' })
      const login = await http().post('/auth/login').set(CSRF).send({ email: 'temp@noctis.pk', password: PASSWORD })
      const rt = setCookies(login).nx_rt.value
      const id = await idOf('temp@noctis.pk')

      const res = await owner.patch(`/users/${id}`).set(CSRF).send({ active: false })
      expect(res.status).toBe(200)
      expect(res.body.active).toBe(false)
      expect(await db.refreshToken.count({ where: { userId: id, revokedAt: null } })).toBe(0)

      const refresh = await http().post('/auth/refresh').set(CSRF).set('Cookie', `nx_rt=${rt}`)
      expect(refresh.status).toBe(401)
      const relogin = await http().post('/auth/login').set(CSRF).send({ email: 'temp@noctis.pk', password: PASSWORD })
      expect(relogin.status).toBe(401)
    })

    it('stops the owner demoting or disabling themself with 400 SELF_LOCK', async () => {
      const demote = await owner.patch(`/users/${ownerId}`).set(CSRF).send({ role: 'MANAGER' })
      expect(demote.status).toBe(400)
      expect(demote.body.code).toBe('SELF_LOCK')
      const disable = await owner.patch(`/users/${ownerId}`).set(CSRF).send({ active: false })
      expect(disable.status).toBe(400)
      expect(disable.body.code).toBe('SELF_LOCK')
      const row = await db.user.findUniqueOrThrow({ where: { id: ownerId } })
      expect(row).toMatchObject({ role: 'OWNER', active: true })
    })

    it('still lets the owner rename themself', async () => {
      const res = await owner.patch(`/users/${ownerId}`).set(CSRF).send({ name: 'Ayesha K', role: 'OWNER', active: true })
      expect(res.status).toBe(200)
      expect(res.body.name).toBe('Ayesha K')
    })

    it('rejects an empty update and an unknown id', async () => {
      const id = await idOf('staff@noctis.pk')
      const empty = await owner.patch(`/users/${id}`).set(CSRF).send({})
      expect(empty.status).toBe(400)
      expect(empty.body.code).toBe('VALIDATION')
      const missing = await owner.patch('/users/does-not-exist').set(CSRF).send({ name: 'Ghost' })
      expect(missing.status).toBe(404)
      expect(missing.body.code).toBe('NOT_FOUND')
    })

    it('is owner only', async () => {
      const staff = await signIn(app, 'staff@noctis.pk')
      const res = await staff.patch(`/users/${ownerId}`).set(CSRF).send({ active: false })
      expect(res.status).toBe(403)
      expect(res.body.code).toBe('FORBIDDEN')
    })
  })
})
