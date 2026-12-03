import { Logger } from '@nestjs/common'
import { config } from './config'
import { createApp } from './create-app'
import { DOCS_PATH, docsEnabled } from './docs/swagger'

async function bootstrap(): Promise<void> {
  const app = await createApp({ docs: true })
  app.enableShutdownHooks()
  // 0.0.0.0 so the host's proxy and health check can reach the app from outside its container
  await app.listen(config.PORT, '0.0.0.0')
  new Logger('Bootstrap').log(`Noctis API listening on 0.0.0.0:${config.PORT}`)
  if (docsEnabled(config)) new Logger('Bootstrap').log(`API docs at /${DOCS_PATH}`)
}

void bootstrap()
