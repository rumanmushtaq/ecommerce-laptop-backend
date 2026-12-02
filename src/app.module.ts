import { Module, RequestMethod } from '@nestjs/common'
import type { DynamicModule, MiddlewareConsumer, NestModule } from '@nestjs/common'
import { ThrottlerModule } from '@nestjs/throttler'
import { AuthModule } from './auth/auth.module'
import { CsrfGuard } from './common/csrf.guard'
import { HealthController } from './health/health.controller'
import { PrismaModule } from './prisma/prisma.module'
import { UsersModule } from './users/users.module'

export interface AppModuleOptions {
  /** Login attempts allowed per IP per minute. */
  loginLimit: number
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Only routes that opt in with @UseGuards(ThrottlerGuard) are limited (today: POST /auth/login).
        ThrottlerModule.forRoot({ throttlers: [{ name: 'login', ttl: 60_000, limit: options.loginLimit }] }),
        PrismaModule,
        AuthModule,
        UsersModule,
      ],
      controllers: [HealthController],
    }
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CsrfGuard).forRoutes({ path: '{*path}', method: RequestMethod.ALL })
  }
}
