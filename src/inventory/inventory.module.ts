import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { InventoryController } from './inventory.controller'
import { InventoryService } from './inventory.service'
import { StockService } from './stock.service'

/** Exports StockService for the modules that move stock (purchasing now; orders and returns later). */
@Module({
  imports: [AuthModule],
  controllers: [InventoryController],
  providers: [InventoryService, StockService],
  exports: [StockService],
})
export class InventoryModule {}
