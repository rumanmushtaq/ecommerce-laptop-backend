import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AttributesService } from './attributes.service'
import { BrandsService } from './brands.service'
import { CatalogController } from './catalog.controller'
import { CategoriesService } from './categories.service'

@Module({
  imports: [AuthModule],
  controllers: [CatalogController],
  providers: [CategoriesService, AttributesService, BrandsService],
})
export class CatalogModule {}
