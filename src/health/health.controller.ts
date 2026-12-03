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

/** GET / answers right away (no database) so a host's health check on "/" passes. */
@Controller()
export class RootController {
  @Get()
  root(): { name: string; ok: true; health: string } {
    return { name: 'Noctis API', ok: true, health: '/health' }
  }
}
