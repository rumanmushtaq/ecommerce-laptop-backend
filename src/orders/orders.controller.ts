import { Body, Controller, Get, Header, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import { z } from 'zod'
import { orderListQuerySchema, orderNoteSchema, orderStatusUpdateSchema, trackQuerySchema } from '../shared'
import type { OrderDetail, SessionCustomer, SessionUser, ShopperOrder, TrackingView } from '../shared'
import { CurrentCustomer, CustomerAuth } from '../account/customer-jwt.guard'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ThrottleBucket } from '../common/throttle'
import { ZodPipe } from '../common/zod.pipe'
import { OrdersService } from './orders.service'
import type { OrderPage } from './orders.service'
import { TrackingService } from './tracking.service'

export const orderPaymentSchema = z.object({ status: z.literal('PAID', 'Only PAID can be set by hand') })

/** Admin orders. Reading needs orders.view; every change needs orders.edit. */
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @Auth('orders.view')
  list(@Query(new ZodPipe(orderListQuerySchema)) query: z.output<typeof orderListQuerySchema>): Promise<OrderPage> {
    return this.orders.list(query)
  }

  @Get(':id')
  @Auth('orders.view')
  detail(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<OrderDetail> {
    return this.orders.detail(id, actor)
  }

  @Post(':id/status')
  @HttpCode(200)
  @Auth('orders.edit')
  status(
    @Param('id') id: string,
    @Body(new ZodPipe(orderStatusUpdateSchema)) body: z.output<typeof orderStatusUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<OrderDetail> {
    return this.orders.updateStatus(id, body, actor)
  }

  @Post(':id/notes')
  @HttpCode(200)
  @Auth('orders.edit')
  note(@Param('id') id: string, @Body(new ZodPipe(orderNoteSchema)) body: z.output<typeof orderNoteSchema>, @CurrentUser() actor: SessionUser): Promise<OrderDetail> {
    return this.orders.addNote(id, body, actor)
  }

  @Post(':id/payment')
  @HttpCode(200)
  @Auth('orders.edit')
  payment(@Param('id') id: string, @Body(new ZodPipe(orderPaymentSchema)) _body: z.output<typeof orderPaymentSchema>, @CurrentUser() actor: SessionUser): Promise<OrderDetail> {
    return this.orders.markPaid(id, actor)
  }
}

/** Public order tracking by number + phone: 20 lookups per minute per IP (the 'track' bucket). */
@Controller('track')
export class TrackingController {
  constructor(private readonly tracking: TrackingService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  @ThrottleBucket('track')
  track(@Query(new ZodPipe(trackQuerySchema)) query: z.output<typeof trackQuerySchema>): Promise<TrackingView> {
    return this.tracking.track(query.number, query.phone)
  }
}

/** The signed-in shopper's own orders (cookie nc_at). */
@Controller('account/orders')
@CustomerAuth()
export class ShopperOrdersController {
  constructor(private readonly tracking: TrackingService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(@CurrentCustomer() customer: SessionCustomer): Promise<{ items: ShopperOrder[] }> {
    return this.tracking.shopperOrders(customer.id)
  }

  @Get(':number')
  @Header('Cache-Control', 'no-store')
  detail(@Param('number') number: string, @CurrentCustomer() customer: SessionCustomer): Promise<TrackingView> {
    return this.tracking.shopperOrder(customer.id, number)
  }
}
