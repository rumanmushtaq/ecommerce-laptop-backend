import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { DiscountsController } from './discounts.controller'
import { DiscountsService } from './discounts.service'

/** Admin discount codes (docs/money-content-contract.md). */
@Module({
  imports: [AuthModule],
  controllers: [DiscountsController],
  providers: [DiscountsService],
})
export class DiscountsModule {}
