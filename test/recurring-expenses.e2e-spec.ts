import type { INestApplication } from '@nestjs/common'
import request from 'supertest'
import type { RecurringExpenseDto, RecurringRunResult } from '../src/shared'
import { config } from '../src/config'
import type { PrismaService } from '../src/prisma/prisma.service'
import { CSRF, makeTeam, resetDb, startApp } from './helpers'
import type { Team } from './helpers'
import { freezeTime, makeCategory, resetMoney, unfreezeTime } from './money-fixture'

const SECRET = 'test-cron-secret-0123456789abcdef'
/** 10:00 in Karachi on Saturday 28 February 2026 (a 28-day month) */
const FEB_28 = '2026-02-28T05:00:00Z'

describe('Recurring expenses and the cron', () => {
  let app: INestApplication
  let db: PrismaService
  let team: Team
  let rent: string
  const http = () => request(app.getHttpServer())
  const saved = { ...config }
  const day = (d: string) => new Date(`${d}T00:00:00Z`)

  beforeAll(async () => {
    ;({ app, db } = await startApp())
    await resetDb(db)
    team = await makeTeam(app, db)
  })
  beforeEach(async () => {
    await resetMoney(db)
    await db.auditLog.deleteMany()
    rent = (await makeCategory(db, 'Rent')).id
  })
  afterEach(() => {
    unfreezeTime()
    Object.assign(config, saved)
  })
  afterAll(async () => {
    await app.close()
  })

  const body = (extra: Record<string, unknown> = {}) => ({
    categoryId: rent,
    title: 'Shop rent',
    amount: 150_000_00,
    dayOfMonth: 1,
    paymentMethod: 'BANK_TRANSFER',
    ...extra,
  })
  /** A row straight in the database (so the create rule does not touch lastRunOn) */
  const row = (data: { title: string; dayOfMonth: number; lastRunOn?: string | null; active?: boolean; amount?: number }) =>
    db.recurringExpense.create({
      data: {
        categoryId: rent,
        title: data.title,
        amount: data.amount ?? 1_000_00,
        dayOfMonth: data.dayOfMonth,
        paymentMethod: 'CASH',
        active: data.active ?? true,
        lastRunOn: data.lastRunOn ? day(data.lastRunOn) : null,
      },
    })
  const runNow = (agent: Team['owner'] = team.accountant) => agent.post('/recurring-expenses/run').set(CSRF)
  const cron = (auth?: string) => {
    const r = http().get('/cron/recurring-expenses')
    return auth === undefined ? r : r.set('Authorization', auth)
  }

  describe('CRUD', () => {
    it('treats a row created on its due day (day 31 → 28 Feb) as already run this month', async () => {
      freezeTime(FEB_28)
      const res = await team.accountant.post('/recurring-expenses').set(CSRF).send(body({ dayOfMonth: 31 }))
      expect(res.status).toBe(201)
      // Counts as done this month, but nothing was added: "Last added" stays empty
      expect(res.body).toMatchObject({ dayOfMonth: 31, lastRunOn: '2026-02-28', lastAddedOn: null, nextRunOn: '2026-03-31', active: true })
      expect((await runNow()).body).toEqual({ created: [] })
    })

    it('does not back-fill a row created after its day; one created before its day waits for it', async () => {
      freezeTime('2026-03-10T05:00:00Z')
      const past = (await team.owner.post('/recurring-expenses').set(CSRF).send(body({ dayOfMonth: 5 }))).body as RecurringExpenseDto
      expect(past).toMatchObject({ lastRunOn: '2026-03-10', nextRunOn: '2026-04-05' })
      const ahead = (await team.owner.post('/recurring-expenses').set(CSRF).send(body({ title: 'Salaries', dayOfMonth: 28 }))).body as RecurringExpenseDto
      expect(ahead).toMatchObject({ lastRunOn: null, nextRunOn: '2026-03-28' })
      // Nothing to add today
      expect((await runNow()).body).toEqual({ created: [] })
      expect(await db.expense.count()).toBe(0)
      expect(await db.auditLog.count({ where: { action: 'recurringExpense.create' } })).toBe(2)
    })

    it('returns the full DTO and lists rows by day of month', async () => {
      freezeTime('2026-03-10T05:00:00Z')
      await team.owner.post('/recurring-expenses').set(CSRF).send(body({ title: 'Salaries', dayOfMonth: 28 }))
      const created = await team.owner.post('/recurring-expenses').set(CSRF).send(body({ active: false }))
      expect(created.body).toEqual<RecurringExpenseDto>({
        id: expect.any(String),
        title: 'Shop rent',
        amount: 150_000_00,
        dayOfMonth: 1,
        paymentMethod: 'BANK_TRANSFER',
        active: false,
        category: { id: rent, name: 'Rent', color: '#ff7a1a' },
        lastRunOn: '2026-03-10',
        lastAddedOn: null,
        nextRunOn: null,
        createdAt: expect.any(String),
      })
      const list = await team.accountant.get('/recurring-expenses')
      expect((list.body.items as RecurringExpenseDto[]).map((r) => [r.title, r.nextRunOn])).toEqual([
        ['Shop rent', null],
        ['Salaries', '2026-03-28'],
      ])
    })

    it('validates the body: day 0/32, amount 0, unknown category', async () => {
      const bad = await team.owner.post('/recurring-expenses').set(CSRF).send(body({ dayOfMonth: 32, amount: 0 }))
      expect(bad.status).toBe(400)
      expect(Object.keys(bad.body.fields).sort()).toEqual(['amount', 'dayOfMonth'])
      expect((await team.owner.post('/recurring-expenses').set(CSRF).send(body({ dayOfMonth: 0 }))).status).toBe(400)
      const missing = await team.owner.post('/recurring-expenses').set(CSRF).send(body({ categoryId: 'nope' }))
      expect(missing.status).toBe(400)
      expect(missing.body.fields).toHaveProperty('categoryId')
    })

    it('PATCH changes only the fields sent (a paused row stays paused), 404 when missing', async () => {
      const r = await row({ title: 'Rent', dayOfMonth: 5, active: false })
      const res = await team.owner.patch(`/recurring-expenses/${r.id}`).set(CSRF).send({ title: 'Shop rent', amount: 160_000_00 })
      expect(res.status).toBe(200)
      expect(res.body).toMatchObject({ title: 'Shop rent', amount: 160_000_00, active: false, dayOfMonth: 5, nextRunOn: null })
      const resumed = await team.owner.patch(`/recurring-expenses/${r.id}`).set(CSRF).send({ active: true })
      expect(resumed.body.active).toBe(true)
      expect((await team.owner.patch(`/recurring-expenses/${r.id}`).set(CSRF).send({ categoryId: 'nope' })).status).toBe(400)
      expect((await team.owner.patch('/recurring-expenses/nope').set(CSRF).send({ title: 'Xyz' })).status).toBe(404)
      expect(await db.auditLog.count({ where: { action: 'recurringExpense.update', entityId: r.id } })).toBe(2)
    })

    it('DELETE keeps the expenses it made (recurringId → null)', async () => {
      freezeTime(FEB_28)
      const r = await row({ title: 'Rent', dayOfMonth: 1 })
      const run = (await runNow()).body as RecurringRunResult
      expect(run.created).toHaveLength(1)
      expect((await team.owner.delete(`/recurring-expenses/${r.id}`).set(CSRF)).status).toBe(204)
      const kept = await db.expense.findUniqueOrThrow({ where: { id: run.created[0].expenseId } })
      expect(kept).toMatchObject({ title: 'Rent', amount: 1_000_00, recurringId: null })
      expect((await team.owner.delete(`/recurring-expenses/${r.id}`).set(CSRF)).status).toBe(404)
      expect(await db.auditLog.count({ where: { action: 'recurringExpense.delete' } })).toBe(1)
    })

    it('lets OWNER and ACCOUNTANT in; MANAGER and STAFF get 403 everywhere (run included)', async () => {
      const r = await row({ title: 'Rent', dayOfMonth: 1 })
      for (const role of ['manager', 'staff'] as const) {
        const a = team[role]
        expect((await a.get('/recurring-expenses')).status).toBe(403)
        expect((await a.post('/recurring-expenses').set(CSRF).send(body())).status).toBe(403)
        expect((await a.patch(`/recurring-expenses/${r.id}`).set(CSRF).send({ title: 'Xyz' })).status).toBe(403)
        expect((await a.delete(`/recurring-expenses/${r.id}`).set(CSRF)).status).toBe(403)
        expect((await runNow(a)).status).toBe(403)
      }
      expect((await http().post('/recurring-expenses/run').set(CSRF)).status).toBe(401)
      expect((await team.owner.post('/recurring-expenses/run')).status).toBe(403) // no CSRF header
      expect(await db.expense.count()).toBe(0)
    })
  })

  describe('the run rule', () => {
    it('adds this month’s expense for due rows only, dated on the due day, and never twice', async () => {
      freezeTime(FEB_28)
      const day31 = await row({ title: 'Salaries', dayOfMonth: 31, amount: 220_000_00 }) // due 28 Feb (short month)
      const late = await row({ title: 'Electricity', dayOfMonth: 15, lastRunOn: '2026-01-15' }) // missed the 15th: catches up
      await row({ title: 'Rent', dayOfMonth: 1, lastRunOn: '2026-02-01' }) // already ran this month
      await row({ title: 'Paused', dayOfMonth: 1, active: false })

      const res = await runNow()
      expect(res.status).toBe(200)
      const created = (res.body as RecurringRunResult).created.sort((a, b) => a.date.localeCompare(b.date))
      expect(created).toEqual([
        { recurringId: late.id, expenseId: expect.any(String), title: 'Electricity', amount: 1_000_00, date: '2026-02-15' },
        { recurringId: day31.id, expenseId: expect.any(String), title: 'Salaries', amount: 220_000_00, date: '2026-02-28' },
      ])
      const salaries = await db.expense.findUniqueOrThrow({ where: { id: created[1].expenseId } })
      expect(salaries).toMatchObject({
        categoryId: rent,
        paymentMethod: 'CASH',
        recurringId: day31.id,
        createdById: null,
        note: 'Added automatically',
        date: day('2026-02-28'),
      })
      expect((await db.recurringExpense.findUniqueOrThrow({ where: { id: day31.id } })).lastRunOn).toEqual(day('2026-02-28'))
      // "Last added" is the date of the expense really added (due day), and empty for rules that added nothing
      const listed = new Map(((await team.accountant.get('/recurring-expenses')).body.items as RecurringExpenseDto[]).map((r) => [r.title, r.lastAddedOn]))
      expect(Object.fromEntries(listed)).toEqual({ Salaries: '2026-02-28', Electricity: '2026-02-15', Rent: null, Paused: null })
      const audits = await db.auditLog.findMany({ where: { action: 'expense.create' } })
      expect(audits).toHaveLength(2)
      expect(audits.every((a) => a.userId === team.ids.accountant && (a.data as { source: string }).source === 'run')).toBe(true)

      // Second run the same day, and later the same month: nothing new
      expect((await runNow()).body).toEqual({ created: [] })
      freezeTime('2026-02-28T18:00:00Z')
      expect((await runNow()).body).toEqual({ created: [] })
      expect(await db.expense.count()).toBe(2)
    })

    it('runs again next month on the new due dates (30-day April: day 31 → 30 April)', async () => {
      freezeTime(FEB_28)
      const day31 = await row({ title: 'Salaries', dayOfMonth: 31 })
      await runNow()
      freezeTime('2026-03-30T05:00:00Z')
      expect((await runNow()).body).toEqual({ created: [] }) // due 31 March
      freezeTime('2026-03-31T05:00:00Z')
      expect((await runNow()).body.created.map((c: { date: string }) => c.date)).toEqual(['2026-03-31'])
      freezeTime('2026-04-29T05:00:00Z')
      expect((await runNow()).body).toEqual({ created: [] })
      freezeTime('2026-04-30T05:00:00Z')
      expect((await runNow()).body.created.map((c: { date: string }) => c.date)).toEqual(['2026-04-30'])
      const list = (await team.owner.get('/recurring-expenses')).body.items as RecurringExpenseDto[]
      expect(list[0]).toMatchObject({ id: day31.id, lastRunOn: '2026-04-30', nextRunOn: '2026-05-31' })
      expect(await db.expense.count({ where: { recurringId: day31.id } })).toBe(3)
    })

    it('uses the Karachi date: 23:59 on 31 March is still March, one second later it is April', async () => {
      const rentRow = await row({ title: 'Rent', dayOfMonth: 1, lastRunOn: '2026-03-01' })
      freezeTime('2026-03-31T18:59:59Z') // 23:59:59 in Karachi, 31 March
      expect((await runNow()).body).toEqual({ created: [] })
      freezeTime('2026-03-31T19:00:00Z') // 00:00 in Karachi, 1 April (still 31 March in UTC)
      const res = (await runNow()).body as RecurringRunResult
      expect(res.created).toEqual([{ recurringId: rentRow.id, expenseId: expect.any(String), title: 'Rent', amount: 1_000_00, date: '2026-04-01' }])
      expect((await db.recurringExpense.findUniqueOrThrow({ where: { id: rentRow.id } })).lastRunOn).toEqual(day('2026-04-01'))
    })

    it('adds the current amount and title when the row was edited before the run', async () => {
      freezeTime(FEB_28)
      const r = await row({ title: 'Rent', dayOfMonth: 1 })
      await team.owner.patch(`/recurring-expenses/${r.id}`).set(CSRF).send({ title: 'Shop rent', amount: 175_000_00 })
      const created = ((await runNow()).body as RecurringRunResult).created
      expect(created).toEqual([expect.objectContaining({ title: 'Shop rent', amount: 175_000_00 })])
    })

    it('never makes two expenses when runs overlap (buttons and cron at the same moment)', async () => {
      Object.assign(config, { CRON_SECRET: SECRET })
      freezeTime(FEB_28)
      const rows = await Promise.all([1, 5, 10, 28, 31].map((d) => row({ title: `Day ${d}`, dayOfMonth: d })))
      const results = await Promise.all([runNow(), runNow(team.owner), cron(`Bearer ${SECRET}`), runNow(), cron(`Bearer ${SECRET}`)])
      expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200])
      const made = results.flatMap((r) => (r.body as RecurringRunResult).created)
      expect(made).toHaveLength(5)
      expect(new Set(made.map((m) => m.recurringId))).toEqual(new Set(rows.map((r) => r.id)))
      expect(await db.expense.count()).toBe(5)
      for (const r of rows) expect(await db.expense.count({ where: { recurringId: r.id } })).toBe(1)
      expect(await db.auditLog.count({ where: { action: 'expense.create' } })).toBe(5)
    })
  })

  describe('GET /cron/recurring-expenses', () => {
    it('answers 401 without the header, with a wrong secret, or with a non-Bearer header', async () => {
      Object.assign(config, { CRON_SECRET: SECRET })
      await row({ title: 'Rent', dayOfMonth: 1, lastRunOn: '2000-01-01' })
      for (const auth of [undefined, 'Bearer wrong-secret-0123456789abcdef', `Basic ${SECRET}`, SECRET, `Bearer ${SECRET}x`]) {
        const res = await cron(auth)
        expect(res.status).toBe(401)
        expect(res.body.code).toBe('UNAUTHENTICATED')
      }
      expect(await db.expense.count()).toBe(0)
    })

    it('answers 401 when CRON_SECRET is not configured, whatever is sent', async () => {
      Object.assign(config, { CRON_SECRET: undefined })
      await row({ title: 'Rent', dayOfMonth: 1, lastRunOn: '2000-01-01' })
      expect((await cron('Bearer ')).status).toBe(401)
      expect((await cron('Bearer undefined')).status).toBe(401)
      expect(await db.expense.count()).toBe(0)
    })

    it('runs the same rule with the right secret (no cookies, no CSRF header) and audits it as the system', async () => {
      Object.assign(config, { CRON_SECRET: SECRET })
      freezeTime(FEB_28)
      const r = await row({ title: 'Rent', dayOfMonth: 1, lastRunOn: '2026-01-01' })
      const res = await cron(`Bearer ${SECRET}`)
      expect(res.status).toBe(200)
      expect(res.headers['cache-control']).toBe('no-store')
      expect(res.body).toEqual({ created: [{ recurringId: r.id, expenseId: expect.any(String), title: 'Rent', amount: 1_000_00, date: '2026-02-01' }] })
      const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'expense.create' } })
      expect(audit).toMatchObject({ userId: null, entityId: res.body.created[0].expenseId, data: { source: 'cron', recurringId: r.id } })
      expect((await cron(`Bearer ${SECRET}`)).body).toEqual({ created: [] })
    })
  })
})
