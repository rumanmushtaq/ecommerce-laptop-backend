import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { ProductsController } from './products.controller'
import { ProductImportService } from './product-import.service'
import { ProductsService } from './products.service'

@Module({
  imports: [AuthModule],
  controllers: [ProductsController],
  providers: [ProductsService, ProductImportService],
})
export class ProductsModule {}
