import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { OrdersModule } from '../orders/orders.module'
import { CustomersController } from './customers.controller'
import { CustomersService } from './customers.service'

/** Admin customers list and detail (docs/orders-contract.md). */
@Module({
  imports: [AuthModule, OrdersModule],
  controllers: [CustomersController],
  providers: [CustomersService],
})
export class CustomersModule {}
