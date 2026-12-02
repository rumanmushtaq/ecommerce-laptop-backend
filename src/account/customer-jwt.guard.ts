import { Injectable, UseGuards, applyDecorators, createParamDecorator } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'
import { CUSTOMER_COOKIES } from '../shared'
import type { SessionCustomer } from '../shared'
import type { Request } from 'express'
import { readCookie } from '../auth/cookies'
import { AccountService } from './account.service'

export type CustomerRequest = Request & { customer?: SessionCustomer }

/** Reads the shopper access cookie (`nc_at`) and puts the shopper on `req.customer`; 401 UNAUTHENTICATED otherwise. */
@Injectable()
export class CustomerJwtGuard implements CanActivate {
  constructor(private readonly account: AccountService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<CustomerRequest>()
    req.customer = await this.account.customerFromAccessToken(readCookie(req, CUSTOMER_COOKIES.access))
    return true
  }
}

/** Signed-in shoppers only. */
export function CustomerAuth() {
  return applyDecorators(UseGuards(CustomerJwtGuard))
}

/** The signed-in shopper (use under `@CustomerAuth()`). */
export const CurrentCustomer = createParamDecorator((_data: unknown, context: ExecutionContext): SessionCustomer => {
  const customer = context.switchToHttp().getRequest<CustomerRequest>().customer
  if (!customer) throw new Error('@CurrentCustomer() used on a route without @CustomerAuth()')
  return customer
})
