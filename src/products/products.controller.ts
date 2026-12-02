import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common'
import type { z } from 'zod'
import { productListQuerySchema, productSchema } from '../shared'
import type { Page, ProductDetail, ProductListItem, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { ProductsService } from './products.service'

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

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
