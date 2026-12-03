import { Body, Controller, Delete, Get, Param, Put, UseInterceptors } from '@nestjs/common'
import type { SessionUser, SiteContentEntry, SiteContentMap } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { PublicCache } from '../store/store.controller'
import { ContentService } from './content.service'

/** Admin content editor (content.edit). The body of PUT is checked against the key's schema in the service. */
@Controller('content')
@Auth('content.edit')
export class ContentController {
  constructor(private readonly content: ContentService) {}

  @Get()
  list(): Promise<{ items: SiteContentEntry[] }> {
    return this.content.list()
  }

  @Put(':key')
  put(@Param('key') key: string, @Body() body: unknown, @CurrentUser() actor: SessionUser): Promise<SiteContentEntry> {
    return this.content.put(key, body, actor)
  }

  @Delete(':key')
  reset(@Param('key') key: string, @CurrentUser() actor: SessionUser): Promise<SiteContentEntry> {
    return this.content.reset(key, actor)
  }
}

/** Public: GET /store/content, cacheable like the other storefront GETs. */
@Controller('store')
export class StoreContentController {
  constructor(private readonly content: ContentService) {}

  @Get('content')
  @UseInterceptors(PublicCache)
  get(): Promise<SiteContentMap> {
    return this.content.map()
  }
}
