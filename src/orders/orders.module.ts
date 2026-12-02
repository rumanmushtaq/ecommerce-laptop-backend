import { Module } from '@nestjs/common'
import { AccountModule } from '../account/account.module'
import { AuthModule } from '../auth/auth.module'
import { InventoryModule } from '../inventory/inventory.module'
import { OrderMailer } from './order-mailer'
import { OrdersController, ShopperOrdersController, TrackingController } from './orders.controller'
import { OrdersService } from './orders.service'
import { TrackingService } from './tracking.service'

/** Admin orders, public tracking and the shopper's "my orders" (docs/orders-contract.md). */
@Module({
  imports: [AuthModule, AccountModule, InventoryModule],
  controllers: [OrdersController, TrackingController, ShopperOrdersController],
  providers: [OrdersService, TrackingService, OrderMailer],
  exports: [OrdersService, OrderMailer],
})
export class OrdersModule {}
