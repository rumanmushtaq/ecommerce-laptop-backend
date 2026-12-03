import { Controller, Get, Header, Query, Res } from '@nestjs/common'
import type { Response } from 'express'
import type { z } from 'zod'
import { dashboardQuerySchema, profitQuerySchema } from '../shared'
import type { DashboardStats, ProfitReport, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { sendCsv } from '../common/csv'
import { ZodPipe } from '../common/zod.pipe'
import { ReportsService } from './reports.service'

type ProfitQuery = z.output<typeof profitQuerySchema>

/** Dashboard (dashboard.view; grossProfit only with costs.view, expenses only with expenses.view) and P&L (reports.profit). */
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('dashboard')
  @Auth('dashboard.view')
  @Header('Cache-Control', 'no-store')
  dashboard(@Query(new ZodPipe(dashboardQuerySchema)) query: z.output<typeof dashboardQuerySchema>, @CurrentUser() actor: SessionUser): Promise<DashboardStats> {
    return this.reports.dashboard(query.days, actor)
  }

  @Get('profit')
  @Auth('reports.profit')
  @Header('Cache-Control', 'no-store')
  profit(@Query(new ZodPipe(profitQuerySchema)) query: ProfitQuery): Promise<ProfitReport> {
    return this.reports.profit(query)
  }

  @Get('profit.csv')
  @Auth('reports.profit')
  async profitCsv(@Query(new ZodPipe(profitQuerySchema)) query: ProfitQuery, @Res() res: Response): Promise<void> {
    const report = await this.reports.profit(query)
    const first = report.months[0].month
    const last = report.months[report.months.length - 1].month
    sendCsv(res, `profit-${first}-to-${last}.csv`, this.reports.profitCsv(report))
  }
}
