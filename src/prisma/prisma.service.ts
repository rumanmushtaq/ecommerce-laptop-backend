import { Injectable } from '@nestjs/common'
import type { OnModuleDestroy } from '@nestjs/common'
import { PrismaClient } from '@prisma/client'
import { config } from '../config'

/** The app's single Prisma client, pointed at config.DATABASE_URL. */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ datasourceUrl: config.DATABASE_URL })
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect()
  }
}
