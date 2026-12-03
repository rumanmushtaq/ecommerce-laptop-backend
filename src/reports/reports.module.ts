import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { ReportsController } from './reports.controller'
import { ReportsService } from './reports.service'

/** Dashboard numbers and the profit & loss report (docs/money-content-contract.md). */
@Module({
  imports: [AuthModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
