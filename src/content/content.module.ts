import { Module } from '@nestjs/common'
import { AuthModule } from '../auth/auth.module'
import { ContentController, StoreContentController } from './content.controller'
import { ContentService } from './content.service'
import { WebRevalidator } from './revalidate'

/** Site content blocks: admin editor and the public read (docs/money-content-contract.md). */
@Module({
  imports: [AuthModule],
  controllers: [ContentController, StoreContentController],
  providers: [ContentService, WebRevalidator],
})
export class ContentModule {}
