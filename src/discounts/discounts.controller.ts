import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common'
import type { z } from 'zod'
import { discountCodeSchema, discountListQuerySchema } from '../shared'
import type { DiscountCodeDto, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { DiscountsService } from './discounts.service'
import type { DiscountPage } from './discounts.service'

/** Discount codes: discounts.edit for everything. */
@Controller('discounts')
@Auth('discounts.edit')
export class DiscountsController {
  constructor(private readonly discounts: DiscountsService) {}

  @Get()
  list(@Query(new ZodPipe(discountListQuerySchema)) query: z.output<typeof discountListQuerySchema>): Promise<DiscountPage> {
    return this.discounts.list(query)
  }

  @Get(':id')
  get(@Param('id') id: string): Promise<DiscountCodeDto> {
    return this.discounts.get(id)
  }

  @Post()
  @HttpCode(201)
  create(@Body(new ZodPipe(discountCodeSchema)) body: z.output<typeof discountCodeSchema>, @CurrentUser() actor: SessionUser): Promise<DiscountCodeDto> {
    return this.discounts.create(body, actor)
  }

  @Patch(':id')
  update(@Param('id') id: string, @Body(new ZodPipe(discountCodeSchema)) body: z.output<typeof discountCodeSchema>, @CurrentUser() actor: SessionUser): Promise<DiscountCodeDto> {
    return this.discounts.update(id, body, actor)
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    return this.discounts.remove(id, actor)
  }
}
