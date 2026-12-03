import { createHash, timingSafeEqual } from 'node:crypto'
import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, Patch, Post, Query, Res, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import type { Response } from 'express'
import type { z } from 'zod'
import {
  expenseCategorySchema,
  expenseCategoryUpdateSchema,
  expenseListQuerySchema,
  expenseSchema,
  recurringExpenseSchema,
  recurringExpenseUpdateSchema,
} from '../shared'
import type { ExpenseCategoryDto, ExpenseDto, ExpensePage, RecurringExpenseDto, RecurringRunResult, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ApiException } from '../common/api-exception'
import { sendCsv } from '../common/csv'
import { karachiDate } from '../common/karachi'
import { ThrottleBucket } from '../common/throttle'
import { ZodPipe } from '../common/zod.pipe'
import { config } from '../config'
import { ExpenseCategoriesService } from './expense-categories.service'
import { ExpensesService } from './expenses.service'
import type { ExpenseListQuery } from './expenses.service'
import { RecurringExpensesService } from './recurring-expenses.service'

@Controller('expense-categories')
@Auth('expenses.view')
export class ExpenseCategoriesController {
  constructor(private readonly categories: ExpenseCategoriesService) {}

  @Get()
  list(): Promise<{ items: ExpenseCategoryDto[] }> {
    return this.categories.list()
  }

  @Post()
  @HttpCode(201)
  @Auth('expenses.edit')
  create(@Body(new ZodPipe(expenseCategorySchema)) body: z.output<typeof expenseCategorySchema>, @CurrentUser() actor: SessionUser): Promise<ExpenseCategoryDto> {
    return this.categories.create(body, actor)
  }

  @Patch(':id')
  @Auth('expenses.edit')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(expenseCategoryUpdateSchema)) body: z.output<typeof expenseCategoryUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<ExpenseCategoryDto> {
    return this.categories.update(id, body, actor)
  }

  @Delete(':id')
  @HttpCode(204)
  @Auth('expenses.edit')
  remove(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    return this.categories.remove(id, actor)
  }
}

@Controller('expenses')
@Auth('expenses.view')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get()
  list(@Query(new ZodPipe(expenseListQuerySchema)) query: ExpenseListQuery): Promise<ExpensePage> {
    return this.expenses.list(query)
  }

  /** Declared before :id so "export.csv" is never read as an id. */
  @Get('export.csv')
  async exportCsv(@Query(new ZodPipe(expenseListQuerySchema)) query: ExpenseListQuery, @Res() res: Response): Promise<void> {
    sendCsv(res, `expenses-${karachiDate()}.csv`, await this.expenses.exportCsv(query))
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<ExpenseDto> {
    return this.expenses.get(id)
  }

  @Post()
  @HttpCode(201)
  @Auth('expenses.edit')
  create(@Body(new ZodPipe(expenseSchema)) body: z.output<typeof expenseSchema>, @CurrentUser() actor: SessionUser): Promise<ExpenseDto> {
    return this.expenses.create(body, actor)
  }

  @Patch(':id')
  @Auth('expenses.edit')
  update(@Param('id') id: string, @Body(new ZodPipe(expenseSchema)) body: z.output<typeof expenseSchema>, @CurrentUser() actor: SessionUser): Promise<ExpenseDto> {
    return this.expenses.update(id, body, actor)
  }

  @Delete(':id')
  @HttpCode(204)
  @Auth('expenses.edit')
  remove(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    return this.expenses.remove(id, actor)
  }
}

@Controller('recurring-expenses')
@Auth('expenses.view')
export class RecurringExpensesController {
  constructor(private readonly recurring: RecurringExpensesService) {}

  @Get()
  list(): Promise<{ items: RecurringExpenseDto[] }> {
    return this.recurring.list()
  }

  /** "Run now": the same rule as the daily cron. Declared before :id. */
  @Post('run')
  @HttpCode(200)
  @Auth('expenses.edit')
  run(@CurrentUser() actor: SessionUser): Promise<RecurringRunResult> {
    return this.recurring.run(actor)
  }

  @Post()
  @HttpCode(201)
  @Auth('expenses.edit')
  create(@Body(new ZodPipe(recurringExpenseSchema)) body: z.output<typeof recurringExpenseSchema>, @CurrentUser() actor: SessionUser): Promise<RecurringExpenseDto> {
    return this.recurring.create(body, actor)
  }

  @Patch(':id')
  @Auth('expenses.edit')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(recurringExpenseUpdateSchema)) body: z.output<typeof recurringExpenseUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<RecurringExpenseDto> {
    return this.recurring.update(id, body, actor)
  }

  @Delete(':id')
  @HttpCode(204)
  @Auth('expenses.edit')
  remove(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    return this.recurring.remove(id, actor)
  }
}

const digest = (s: string) => createHash('sha256').update(s).digest()

/** True when `header` is exactly "Bearer <secret>" (constant-time compare). Always false without a secret. */
export function bearerMatches(header: string | undefined, secret: string | undefined): boolean {
  if (!secret || !header) return false
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`))
}

/** Vercel Cron: GET with `Authorization: Bearer <CRON_SECRET>`. 401 without the secret or when it is not configured. */
@Controller('cron')
export class CronController {
  constructor(private readonly recurring: RecurringExpensesService) {}

  @Get('recurring-expenses')
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  @ThrottleBucket('cron')
  recurringExpenses(@Headers('authorization') authorization: string | undefined): Promise<RecurringRunResult> {
    if (!bearerMatches(authorization, config.CRON_SECRET)) throw new ApiException(401, 'UNAUTHENTICATED', 'Missing or wrong cron secret')
    return this.recurring.run(null)
  }
}
