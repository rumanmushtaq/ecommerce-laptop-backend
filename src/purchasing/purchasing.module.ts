import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { InventoryModule } from '../inventory/inventory.module'
import { PurchaseOrdersController, SuppliersController } from './purchasing.controller'
import { PurchaseOrdersService } from './purchase-orders.service'
import { SuppliersService } from './suppliers.service'

@Module({
  imports: [AuthModule, InventoryModule],
  controllers: [SuppliersController, PurchaseOrdersController],
  providers: [SuppliersService, PurchaseOrdersService],
})
export class PurchasingModule {}
