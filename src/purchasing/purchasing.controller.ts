import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common'
import type { z } from 'zod'
import { listQuerySchema, purchaseOrderSchema, supplierSchema, supplierUpdateSchema } from '../shared'
import type { ListQuery, Page, PurchaseOrderDto, SessionUser, SupplierDto } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { PurchaseOrdersService, purchaseOrderListQuerySchema } from './purchase-orders.service'
import { SuppliersService } from './suppliers.service'

@Controller('suppliers')
@Auth('purchasing.manage')
export class SuppliersController {
  constructor(private readonly suppliers: SuppliersService) {}

  @Get()
  list(@Query(new ZodPipe(listQuerySchema)) query: ListQuery): Promise<Page<SupplierDto>> {
    return this.suppliers.list(query)
  }

  @Post()
  @HttpCode(201)
  create(@Body(new ZodPipe(supplierSchema)) body: z.output<typeof supplierSchema>, @CurrentUser() actor: SessionUser): Promise<SupplierDto> {
    return this.suppliers.create(body, actor)
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(supplierUpdateSchema)) body: z.output<typeof supplierUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<SupplierDto> {
    return this.suppliers.update(id, body, actor)
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    await this.suppliers.remove(id, actor)
  }
}

/** Receiving does not need inventory.adjust: purchasing.manage (incl. accountants) may receive. */
@Controller('purchase-orders')
@Auth('purchasing.manage')
export class PurchaseOrdersController {
  constructor(private readonly orders: PurchaseOrdersService) {}

  @Get()
  list(@Query(new ZodPipe(purchaseOrderListQuerySchema)) query: z.output<typeof purchaseOrderListQuerySchema>): Promise<Page<PurchaseOrderDto>> {
    return this.orders.list(query)
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<PurchaseOrderDto> {
    return this.orders.get(id)
  }

  @Post()
  @HttpCode(201)
  create(
    @Body(new ZodPipe(purchaseOrderSchema)) body: z.output<typeof purchaseOrderSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<PurchaseOrderDto> {
    return this.orders.create(body, actor)
  }

  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body(new ZodPipe(purchaseOrderSchema)) body: z.output<typeof purchaseOrderSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<PurchaseOrderDto> {
    return this.orders.update(id, body, actor)
  }

  @Post(':id/order')
  @HttpCode(200)
  order(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<PurchaseOrderDto> {
    return this.orders.order(id, actor)
  }

  @Post(':id/receive')
  @HttpCode(200)
  receive(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<PurchaseOrderDto> {
    return this.orders.receive(id, actor)
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<PurchaseOrderDto> {
    return this.orders.cancel(id, actor)
  }
}
