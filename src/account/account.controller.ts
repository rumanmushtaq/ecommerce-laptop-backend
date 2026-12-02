import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import {
  CUSTOMER_COOKIES,
  changePasswordSchema,
  customerProfileSchema,
  customerRegisterSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '../shared'
import type {
  ChangePasswordInput,
  CustomerProfileInput,
  CustomerRegisterInput,
  ForgotPasswordInput,
  LoginInput,
  ResetPasswordInput,
  SessionCustomer,
  VerifyEmailInput,
} from '../shared'
import type { Request, Response } from 'express'
import { clearSessionCookies, readCookie, setSessionCookies } from '../auth/cookies'
import { ZodPipe } from '../common/zod.pipe'
import { AccountService } from './account.service'
import { CurrentCustomer, CustomerAuth } from './customer-jwt.guard'

function refreshCookie(req: Request): string | undefined {
  return readCookie(req, CUSTOMER_COOKIES.refresh)
}

/** Shopper accounts (cookies nc_at / nc_rt). Throttled routes allow 5 requests per minute per IP each. */
@Controller('account')
export class AccountController {
  constructor(private readonly account: AccountService) {}

  @Post('register')
  @HttpCode(201)
  @UseGuards(ThrottlerGuard)
  async register(
    @Body(new ZodPipe(customerRegisterSchema)) body: CustomerRegisterInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<SessionCustomer> {
    const { customer, tokens } = await this.account.register(body)
    setSessionCookies(res, CUSTOMER_COOKIES, tokens)
    return customer
  }

  @Post('login')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  async login(@Body(new ZodPipe(loginSchema)) body: LoginInput, @Res({ passthrough: true }) res: Response): Promise<SessionCustomer> {
    const { customer, tokens } = await this.account.login(body)
    setSessionCookies(res, CUSTOMER_COOKIES, tokens)
    return customer
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionCustomer> {
    try {
      const { customer, tokens } = await this.account.refresh(refreshCookie(req))
      setSessionCookies(res, CUSTOMER_COOKIES, tokens)
      return customer
    } catch (e) {
      clearSessionCookies(res, CUSTOMER_COOKIES)
      throw e
    }
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.account.logout(refreshCookie(req))
    clearSessionCookies(res, CUSTOMER_COOKIES)
  }

  @Get('me')
  @CustomerAuth()
  me(@CurrentCustomer() customer: SessionCustomer): SessionCustomer {
    return customer
  }

  @Patch('me')
  @CustomerAuth()
  updateMe(
    @Body(new ZodPipe(customerProfileSchema)) body: CustomerProfileInput,
    @CurrentCustomer() customer: SessionCustomer,
  ): Promise<SessionCustomer> {
    return this.account.updateProfile(customer, body)
  }

  /** Other sessions end; this one continues with rotated cookies. */
  @Post('change-password')
  @HttpCode(204)
  @CustomerAuth()
  @UseGuards(ThrottlerGuard)
  async changePassword(
    @Body(new ZodPipe(changePasswordSchema)) body: ChangePasswordInput,
    @CurrentCustomer() customer: SessionCustomer,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    setSessionCookies(res, CUSTOMER_COOKIES, await this.account.changePassword(customer, body))
  }

  /** Always 204, so the response never tells whether the email has an account. */
  @Post('forgot-password')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  async forgotPassword(@Body(new ZodPipe(forgotPasswordSchema)) body: ForgotPasswordInput): Promise<void> {
    await this.account.forgotPassword(body)
  }

  @Post('reset-password')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  async resetPassword(@Body(new ZodPipe(resetPasswordSchema)) body: ResetPasswordInput): Promise<void> {
    await this.account.resetPassword(body)
  }

  @Post('verify-email')
  @HttpCode(200)
  verifyEmail(@Body(new ZodPipe(verifyEmailSchema)) body: VerifyEmailInput): Promise<SessionCustomer> {
    return this.account.verifyEmail(body)
  }

  @Post('resend-verification')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  @CustomerAuth()
  async resendVerification(@CurrentCustomer() customer: SessionCustomer): Promise<void> {
    await this.account.resendVerification(customer)
  }
}
