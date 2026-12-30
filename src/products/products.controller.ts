import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common'
import type { z } from 'zod'
import { importCheckSchema, importProductsSchema, productListQuerySchema, productSchema } from '../shared'
import type { ImportResult, Page, ProductDetail, ProductListItem, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { ProductImportService } from './product-import.service'
import { ProductsService } from './products.service'

@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly imports: ProductImportService,
  ) {}

  @Get()
  @Auth('catalog.view')
  list(
    @Query(new ZodPipe(productListQuerySchema)) query: z.output<typeof productListQuerySchema>,
    @CurrentUser() viewer: SessionUser,
  ): Promise<Page<ProductListItem>> {
    return this.products.list(query, viewer)
  }

  @Get(':id')
  @Auth('catalog.view')
  get(@Param('id') id: string, @CurrentUser() viewer: SessionUser): Promise<ProductDetail> {
    return this.products.get(id, viewer)
  }

  @Post()
  @HttpCode(201)
  @Auth('catalog.edit')
  create(@Body(new ZodPipe(productSchema)) body: z.output<typeof productSchema>, @CurrentUser() actor: SessionUser): Promise<ProductDetail> {
    return this.products.create(body, actor)
  }

  /** Which of these product codes are already in the shop (the preview before a sheet import). */
  @Post('import/check')
  @HttpCode(200)
  @Auth('catalog.edit')
  importCheck(@Body(new ZodPipe(importCheckSchema)) body: z.output<typeof importCheckSchema>): Promise<{ existing: string[] }> {
    return this.imports.check(body.skus)
  }

  /** Adds products from a sheet. Codes already in the shop are skipped, never overwritten. */
  @Post('import')
  @HttpCode(200)
  @Auth('catalog.edit')
  import(@Body(new ZodPipe(importProductsSchema)) body: z.output<typeof importProductsSchema>, @CurrentUser() actor: SessionUser): Promise<ImportResult> {
    return this.imports.run(body.products, actor)
  }

  @Patch(':id')
  @Auth('catalog.edit')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(productSchema)) body: z.output<typeof productSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<ProductDetail> {
    return this.products.update(id, body, actor)
  }

  @Delete(':id')
  @HttpCode(204)
  @Auth('catalog.edit')
  async archive(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    await this.products.archive(id, actor)
  }
}
