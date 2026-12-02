import { Module } from '@nestjs/common'
import { BagService } from './bag.service'
import { StoreController } from './store.controller'
import { StoreFacetsService } from './store-facets'
import { StoreService } from './store.service'

/** Public storefront API (docs/store-contract.md). */
@Module({
  controllers: [StoreController],
  providers: [StoreService, StoreFacetsService, BagService],
  exports: [BagService],
})
export class StoreModule {}
