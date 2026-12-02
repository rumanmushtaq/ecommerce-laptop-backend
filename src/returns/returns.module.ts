import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { InventoryModule } from '../inventory/inventory.module'
import { OrdersModule } from '../orders/orders.module'
import { ReturnsController } from './returns.controller'
import { ReturnsService } from './returns.service'

/** Shopper return requests and the admin returns flow (docs/orders-contract.md). */
@Module({
  imports: [AuthModule, InventoryModule, OrdersModule],
  controllers: [ReturnsController],
  providers: [ReturnsService],
})
export class ReturnsModule {}
