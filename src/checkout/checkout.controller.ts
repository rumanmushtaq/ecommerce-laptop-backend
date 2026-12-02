import { Body, Controller, Header, HttpCode, Post, Req, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import type { Request } from 'express'
import { CUSTOMER_COOKIES, checkoutSchema } from '../shared'
import type { CheckoutQuote, CheckoutResult, SessionCustomer } from '../shared'
import { AccountService } from '../account/account.service'
import { readCookie } from '../auth/cookies'
import { ThrottleBucket } from '../common/throttle'
import { ZodPipe } from '../common/zod.pipe'
import { CheckoutService } from './checkout.service'
import type { CheckoutData, QuoteData } from './checkout.service'

export const checkoutQuoteSchema = checkoutSchema.pick({ lines: true, promoCode: true })

/** Public cash-on-delivery checkout. A valid shopper cookie links the order to that account; anything else is a guest. */
@Controller('checkout')
export class CheckoutController {
  constructor(
    private readonly checkoutService: CheckoutService,
    private readonly account: AccountService,
  ) {}

  /** Shares the 'bag' bucket (60/min/IP): it also answers whether a promo code exists. */
  @Post('quote')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  @ThrottleBucket('bag')
  quote(@Body(new ZodPipe(checkoutQuoteSchema)) body: QuoteData): Promise<CheckoutQuote> {
    return this.checkoutService.quote(body)
  }

  /** 10 orders per minute per IP (the 'checkout' bucket). */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  @ThrottleBucket('checkout')
  async checkout(@Body(new ZodPipe(checkoutSchema)) body: CheckoutData, @Req() req: Request): Promise<CheckoutResult> {
    return this.checkoutService.checkout(body, await this.optionalShopper(req))
  }

  /** The signed-in shopper when `nc_at` is present and valid; an expired or forged cookie just means "guest". */
  private async optionalShopper(req: Request): Promise<SessionCustomer | undefined> {
    const token = readCookie(req, CUSTOMER_COOKIES.access)
    if (!token) return undefined
    try {
      return await this.account.customerFromAccessToken(token)
    } catch {
      return undefined
    }
  }
}
