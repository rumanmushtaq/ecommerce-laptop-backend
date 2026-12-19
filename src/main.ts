import { Logger } from '@nestjs/common'
import { config } from './config'
import { createApp } from './create-app'
import { DOCS_PATH, docsEnabled } from './docs/swagger'

async function bootstrap(): Promise<void> {
  const app = await createApp({ docs: true })
  app.enableShutdownHooks()
  // Production: 0.0.0.0 so the host's proxy and health check can reach the app from outside its container.
  // Development: loopback only, so nobody on the same Wi-Fi reaches the API or its open /docs.
  const host = config.HOST ?? (config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1')
  await app.listen(config.PORT, host)
  new Logger('Bootstrap').log(`Noctis API listening on ${host}:${config.PORT}`)
  if (docsEnabled(config)) new Logger('Bootstrap').log(`API docs at /${DOCS_PATH}`)
}

void bootstrap()
