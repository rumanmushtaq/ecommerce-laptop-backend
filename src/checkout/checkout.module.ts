import { Module } from '@nestjs/common'
import { AccountModule } from '../account/account.module'
import { InventoryModule } from '../inventory/inventory.module'
import { OrdersModule } from '../orders/orders.module'
import { StoreModule } from '../store/store.module'
import { CheckoutController } from './checkout.controller'
import { CheckoutService } from './checkout.service'

/** POST /checkout/quote and POST /checkout (docs/orders-contract.md). */
@Module({
  imports: [AccountModule, InventoryModule, OrdersModule, StoreModule],
  controllers: [CheckoutController],
  providers: [CheckoutService],
})
export class CheckoutModule {}
