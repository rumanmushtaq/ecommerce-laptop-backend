import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import { AUTH_COOKIES, changePasswordSchema, forgotPasswordSchema, loginSchema, resetPasswordSchema } from '../shared'
import type { ChangePasswordInput, ForgotPasswordInput, LoginInput, ResetPasswordInput, SessionUser } from '../shared'
import type { Request, Response } from 'express'
import { ZodPipe } from '../common/zod.pipe'
import { AuthService } from './auth.service'
import { clearAuthCookies, readCookie, setAuthCookies } from './cookies'
import { CurrentUser } from './current-user.decorator'
import { Auth } from './roles.decorator'

function refreshCookie(req: Request): string | undefined {
  return readCookie(req, AUTH_COOKIES.refresh)
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** 5 attempts per minute per IP (ThrottlerModule 'login' throttler, counted per route). */
  @Post('login')
  @HttpCode(200)
  @UseGuards(ThrottlerGuard)
  async login(@Body(new ZodPipe(loginSchema)) body: LoginInput, @Res({ passthrough: true }) res: Response): Promise<SessionUser> {
    const { user, tokens } = await this.auth.login(body)
    setAuthCookies(res, tokens)
    return user
  }

  @Post('refresh')
  @HttpCode(200)
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionUser> {
    try {
      const { user, tokens } = await this.auth.refresh(refreshCookie(req))
      setAuthCookies(res, tokens)
      return user
    } catch (e) {
      clearAuthCookies(res)
      throw e
    }
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(refreshCookie(req))
    clearAuthCookies(res)
  }

  @Get('me')
  @Auth()
  me(@CurrentUser() user: SessionUser): SessionUser {
    return user
  }

  /** Always 204, so the response never tells whether the email has an account. 5 per minute per IP. */
  @Post('forgot-password')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  async forgotPassword(@Body(new ZodPipe(forgotPasswordSchema)) body: ForgotPasswordInput): Promise<void> {
    await this.auth.forgotPassword(body)
  }

  @Post('reset-password')
  @HttpCode(204)
  @UseGuards(ThrottlerGuard)
  async resetPassword(@Body(new ZodPipe(resetPasswordSchema)) body: ResetPasswordInput): Promise<void> {
    await this.auth.resetPassword(body)
  }

  /** Other sessions end; this one continues with rotated cookies. */
  @Post('change-password')
  @HttpCode(204)
  @Auth()
  @UseGuards(ThrottlerGuard)
  async changePassword(
    @Body(new ZodPipe(changePasswordSchema)) body: ChangePasswordInput,
    @CurrentUser() user: SessionUser,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    setAuthCookies(res, await this.auth.changePassword(user, body))
  }
}
