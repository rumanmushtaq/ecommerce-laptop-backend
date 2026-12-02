import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import { AUTH_COOKIES, loginSchema } from '../shared'
import type { LoginInput, SessionUser } from '../shared'
import type { Request, Response } from 'express'
import { ZodPipe } from '../common/zod.pipe'
import { AuthService } from './auth.service'
import { clearAuthCookies, setAuthCookies } from './cookies'
import { CurrentUser } from './current-user.decorator'
import { Auth } from './roles.decorator'

function refreshCookie(req: Request): string | undefined {
  return (req.cookies as Record<string, string | undefined> | undefined)?.[AUTH_COOKIES.refresh]
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /** 5 attempts per minute per IP (ThrottlerModule 'login' throttler). */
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
}
