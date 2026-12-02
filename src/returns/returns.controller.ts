import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import type { z } from 'zod'
import { returnDecisionSchema, returnListQuerySchema, returnReceiveSchema, returnRefundSchema, returnRequestSchema } from '../shared'
import type { ReturnDto, ReturnStatus, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ThrottleBucket } from '../common/throttle'
import { ZodPipe } from '../common/zod.pipe'
import { ReturnsService } from './returns.service'
import type { ReturnPage } from './returns.service'

/** POST /returns is public (number + phone, like tracking); everything else is admin (orders.view / orders.edit). */
@Controller('returns')
export class ReturnsController {
  constructor(private readonly returns: ReturnsService) {}

  /** 20 per minute per IP (the 'track' bucket, counted apart from GET /track). */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  @ThrottleBucket('track')
  request(@Body(new ZodPipe(returnRequestSchema)) body: z.output<typeof returnRequestSchema>): Promise<{ id: string; status: ReturnStatus }> {
    return this.returns.request(body)
  }

  @Get()
  @Auth('orders.view')
  list(@Query(new ZodPipe(returnListQuerySchema)) query: z.output<typeof returnListQuerySchema>): Promise<ReturnPage> {
    return this.returns.list(query)
  }

  @Get(':id')
  @Auth('orders.view')
  get(@Param('id') id: string): Promise<ReturnDto> {
    return this.returns.get(id)
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Auth('orders.edit')
  approve(@Param('id') id: string, @Body(new ZodPipe(returnDecisionSchema)) body: z.output<typeof returnDecisionSchema>, @CurrentUser() actor: SessionUser): Promise<ReturnDto> {
    return this.returns.approve(id, body, actor)
  }

  @Post(':id/reject')
  @HttpCode(200)
  @Auth('orders.edit')
  reject(@Param('id') id: string, @Body(new ZodPipe(returnDecisionSchema)) body: z.output<typeof returnDecisionSchema>, @CurrentUser() actor: SessionUser): Promise<ReturnDto> {
    return this.returns.reject(id, body, actor)
  }

  @Post(':id/receive')
  @HttpCode(200)
  @Auth('orders.edit')
  receive(@Param('id') id: string, @Body(new ZodPipe(returnReceiveSchema)) body: z.output<typeof returnReceiveSchema>, @CurrentUser() actor: SessionUser): Promise<ReturnDto> {
    return this.returns.receive(id, body, actor)
  }

  @Post(':id/refund')
  @HttpCode(200)
  @Auth('orders.edit')
  refund(@Param('id') id: string, @Body(new ZodPipe(returnRefundSchema)) body: z.output<typeof returnRefundSchema>, @CurrentUser() actor: SessionUser): Promise<ReturnDto> {
    return this.returns.refund(id, body, actor)
  }
}
