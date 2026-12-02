import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { AccountController } from './account.controller'
import { AccountService } from './account.service'
import { CustomerJwtGuard } from './customer-jwt.guard'

/** Shopper accounts under /account (AuthModule supplies the JwtService). */
@Module({
  imports: [AuthModule],
  controllers: [AccountController],
  providers: [AccountService, CustomerJwtGuard],
  exports: [AccountService, CustomerJwtGuard],
})
export class AccountModule {}
