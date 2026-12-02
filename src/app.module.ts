import { Module, RequestMethod } from '@nestjs/common'
import type { DynamicModule, MiddlewareConsumer, NestModule } from '@nestjs/common'
import { ThrottlerModule } from '@nestjs/throttler'
import { AccountModule } from './account/account.module'
import { AuthModule } from './auth/auth.module'
import { CatalogModule } from './catalog/catalog.module'
import { CsrfGuard } from './common/csrf.guard'
import { throttleBucketOf } from './common/throttle'
import { HealthController } from './health/health.controller'
import { InventoryModule } from './inventory/inventory.module'
import { MailModule } from './mail/mail.module'
import { PrismaModule } from './prisma/prisma.module'
import { ProductsModule } from './products/products.module'
import { PurchasingModule } from './purchasing/purchasing.module'
import { StoreModule } from './store/store.module'
import { UploadsModule } from './uploads/uploads.module'
import { UsersModule } from './users/users.module'

export interface AppModuleOptions {
  /** Requests allowed per IP per minute on each throttled route (login, register, forgot-password, resend-verification). */
  loginLimit: number
  /** Requests allowed per IP per minute on POST /store/bag/quote. */
  bagQuoteLimit: number
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Only routes that opt in with @UseGuards(ThrottlerGuard) are limited, each route counted separately:
        // /auth/login, /auth/forgot-password and /account/{register,login,forgot-password,resend-verification}
        // use the 'login' bucket; /store/bag/quote (marked @ThrottleBucket('bag')) uses the 'bag' bucket.
        ThrottlerModule.forRoot({
          throttlers: [
            { name: 'login', ttl: 60_000, limit: options.loginLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'login' },
            { name: 'bag', ttl: 60_000, limit: options.bagQuoteLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'bag' },
          ],
        }),
        PrismaModule,
        MailModule,
        AuthModule,
        UsersModule,
        AccountModule,
        UploadsModule,
        CatalogModule,
        ProductsModule,
        InventoryModule,
        PurchasingModule,
        StoreModule,
      ],
      controllers: [HealthController],
    }
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CsrfGuard).forRoutes({ path: '{*path}', method: RequestMethod.ALL })
  }
}
