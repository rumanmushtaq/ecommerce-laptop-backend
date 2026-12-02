import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common'
import { z } from 'zod'
import { inventoryQuerySchema, stockAdjustmentSchema } from '../shared'
import type { InventoryRow, Page, SessionUser, StockMovementDto } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { InventoryService } from './inventory.service'

const movementsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
})

@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventory: InventoryService) {}

  @Get()
  @Auth('catalog.view')
  list(
    @Query(new ZodPipe(inventoryQuerySchema)) query: z.output<typeof inventoryQuerySchema>,
    @CurrentUser() viewer: SessionUser,
  ): Promise<Page<InventoryRow>> {
    return this.inventory.list(query, viewer)
  }

  @Post('adjust')
  @HttpCode(201)
  @Auth('inventory.adjust')
  adjust(
    @Body(new ZodPipe(stockAdjustmentSchema)) body: z.output<typeof stockAdjustmentSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<InventoryRow> {
    return this.inventory.adjust(body, actor)
  }

  @Get(':variantId/movements')
  @Auth('catalog.view')
  movements(
    @Param('variantId') variantId: string,
    @Query(new ZodPipe(movementsQuerySchema)) query: z.output<typeof movementsQuerySchema>,
    @CurrentUser() viewer: SessionUser,
  ): Promise<Page<StockMovementDto>> {
    return this.inventory.movements(variantId, query, viewer)
  }
}
