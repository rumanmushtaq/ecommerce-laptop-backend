import { Module, RequestMethod } from '@nestjs/common'
import type { DynamicModule, MiddlewareConsumer, NestModule } from '@nestjs/common'
import { ThrottlerModule } from '@nestjs/throttler'
import { AccountModule } from './account/account.module'
import { AuthModule } from './auth/auth.module'
import { CatalogModule } from './catalog/catalog.module'
import { CheckoutModule } from './checkout/checkout.module'
import { CsrfGuard } from './common/csrf.guard'
import { ContentModule } from './content/content.module'
import { CustomersModule } from './customers/customers.module'
import { DiscountsModule } from './discounts/discounts.module'
import { ExpensesModule } from './expenses/expenses.module'
import { throttleBucketOf } from './common/throttle'
import { HealthController, RootController } from './health/health.controller'
import { InventoryModule } from './inventory/inventory.module'
import { MailModule } from './mail/mail.module'
import { OrdersModule } from './orders/orders.module'
import { PrismaModule } from './prisma/prisma.module'
import { ProductsModule } from './products/products.module'
import { PurchasingModule } from './purchasing/purchasing.module'
import { ReportsModule } from './reports/reports.module'
import { ReturnsModule } from './returns/returns.module'
import { StoreModule } from './store/store.module'
import { UploadsModule } from './uploads/uploads.module'
import { UsersModule } from './users/users.module'

export interface AppModuleOptions {
  /** Requests allowed per IP per minute on each throttled route (login, register, forgot-password, resend-verification). */
  loginLimit: number
  /** Requests allowed per IP per minute on POST /store/bag/quote and POST /checkout/quote. */
  bagQuoteLimit: number
  /** Orders placed per IP per minute (POST /checkout). */
  checkoutLimit: number
  /** Requests per IP per minute on GET /track and POST /returns (each route counted separately). */
  trackLimit: number
  /** Requests per IP per minute on GET /cron/recurring-expenses. */
  cronLimit: number
}

@Module({})
export class AppModule implements NestModule {
  static forRoot(options: AppModuleOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        // Only routes that opt in with @UseGuards(ThrottlerGuard) are limited, each route counted separately:
        // /auth/login, /auth/forgot-password and /account/{register,login,forgot-password,resend-verification}
        // use the 'login' bucket; /store/bag/quote and /checkout/quote (marked @ThrottleBucket('bag')) use the 'bag'
        // bucket; POST /checkout uses 'checkout'; GET /track and POST /returns use 'track'; GET /cron/* uses 'cron'.
        ThrottlerModule.forRoot({
          throttlers: [
            { name: 'login', ttl: 60_000, limit: options.loginLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'login' },
            { name: 'bag', ttl: 60_000, limit: options.bagQuoteLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'bag' },
            { name: 'checkout', ttl: 60_000, limit: options.checkoutLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'checkout' },
            { name: 'track', ttl: 60_000, limit: options.trackLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'track' },
            { name: 'cron', ttl: 60_000, limit: options.cronLimit, skipIf: (ctx) => throttleBucketOf(ctx) !== 'cron' },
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
        OrdersModule,
        CheckoutModule,
        ReturnsModule,
        CustomersModule,
        ExpensesModule,
        DiscountsModule,
        ReportsModule,
        ContentModule,
      ],
      controllers: [RootController, HealthController],
    }
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CsrfGuard).forRoutes({ path: '{*path}', method: RequestMethod.ALL })
  }
}
