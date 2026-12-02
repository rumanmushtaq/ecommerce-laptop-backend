import { Controller, Get } from '@nestjs/common'
import { ApiException } from '../common/api-exception'
import { PrismaService } from '../prisma/prisma.service'

@Controller('health')
export class HealthController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async check(): Promise<{ ok: true; db: true }> {
    try {
      await this.db.$queryRaw`SELECT 1`
    } catch {
      throw new ApiException(503, 'DB_UNAVAILABLE', 'Database is not reachable')
    }
    return { ok: true, db: true }
  }
}
