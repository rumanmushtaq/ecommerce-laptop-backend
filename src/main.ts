import { Logger } from '@nestjs/common'
import { config } from './config'
import { createApp } from './create-app'
import { DOCS_PATH, docsEnabled } from './docs/swagger'

async function bootstrap(): Promise<void> {
  const app = await createApp({ docs: true })
  app.enableShutdownHooks()
  await app.listen(config.PORT)
  new Logger('Bootstrap').log(`Noctis API listening on http://localhost:${config.PORT}`)
  if (docsEnabled(config)) new Logger('Bootstrap').log(`API docs at http://localhost:${config.PORT}/${DOCS_PATH}`)
}

void bootstrap()
