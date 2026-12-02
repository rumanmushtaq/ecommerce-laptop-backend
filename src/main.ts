import { Logger } from '@nestjs/common'
import { config } from './config'
import { createApp } from './create-app'

async function bootstrap(): Promise<void> {
  const app = await createApp()
  app.enableShutdownHooks()
  await app.listen(config.PORT)
  new Logger('Bootstrap').log(`Noctis API listening on http://localhost:${config.PORT}`)
}

void bootstrap()
