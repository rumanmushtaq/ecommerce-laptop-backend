import { Controller, Get, Param, Query } from '@nestjs/common'
import type { z } from 'zod'
import { customerListQuerySchema } from '../shared'
import type { CustomerDetail, CustomerListItem, Page } from '../shared'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { CustomersService } from './customers.service'

@Controller('customers')
@Auth('customers.view')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  list(@Query(new ZodPipe(customerListQuerySchema)) query: z.output<typeof customerListQuerySchema>): Promise<Page<CustomerListItem>> {
    return this.customers.list(query)
  }

  @Get(':id')
  detail(@Param('id') id: string): Promise<CustomerDetail> {
    return this.customers.detail(id)
  }
}
