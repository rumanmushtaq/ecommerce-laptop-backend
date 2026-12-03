import { Body, Controller, Get, Header, HttpCode, Injectable, Param, Post, Query, UseGuards, UseInterceptors } from '@nestjs/common'
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import { ThrottlerGuard } from '@nestjs/throttler'
import type { Response } from 'express'
import type { Observable } from 'rxjs'
import { tap } from 'rxjs'
import { bagQuoteSchema, decodeShopFilters, storePageSizeSchema } from '../shared'
import type { BagQuoteInput, BagQuoteLine, StoreCategory, StoreFacets, StoreProductDetail, StoreProductPage, StoreSuggestions } from '../shared'
import { ThrottleBucket } from '../common/throttle'
import { ZodPipe } from '../common/zod.pipe'
import { BagService } from './bag.service'
import { StoreFacetsService } from './store-facets'
import { StoreService } from './store.service'

export const STORE_CACHE_CONTROL = 'public, max-age=30, s-maxage=60, stale-while-revalidate=300'

/** Marks a successful response cacheable (errors such as 404 are not). */
@Injectable()
export class PublicCache implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(tap(() => context.switchToHttp().getResponse<Response>().setHeader('Cache-Control', STORE_CACHE_CONTROL)))
  }
}

type RawQuery = Record<string, unknown>

/** Query values as plain strings (first of repeated keys; nested objects dropped). */
function plainQuery(query: RawQuery): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(query ?? {})) {
    const first = Array.isArray(v) ? v[0] : v
    if (typeof first === 'string') out[k] = first
  }
  return out
}

/** Public storefront API: no login; GETs are cacheable, the bag quote is rate limited. */
@Controller('store')
export class StoreController {
  constructor(
    private readonly store: StoreService,
    private readonly facetsService: StoreFacetsService,
    private readonly bag: BagService,
  ) {}

  @Get('categories')
  @UseInterceptors(PublicCache)
  categories(): Promise<{ items: StoreCategory[] }> {
    return this.store.categories()
  }

  @Get('products')
  @UseInterceptors(PublicCache)
  products(@Query() query: RawQuery): Promise<StoreProductPage> {
    const q = plainQuery(query)
    const pageSize = storePageSizeSchema.safeParse(q.pageSize)
    return this.store.products(decodeShopFilters(q), pageSize.success ? pageSize.data : 24)
  }

  @Get('facets')
  @UseInterceptors(PublicCache)
  facets(@Query() query: RawQuery): Promise<StoreFacets> {
    return this.facetsService.facets(decodeShopFilters(plainQuery(query)))
  }

  @Get('products/:slug')
  @UseInterceptors(PublicCache)
  product(@Param('slug') slug: string): Promise<StoreProductDetail> {
    return this.store.product(slug)
  }

  @Get('suggest')
  @UseInterceptors(PublicCache)
  suggest(@Query() query: RawQuery): Promise<StoreSuggestions> {
    return this.store.suggest(plainQuery(query).q ?? '')
  }

  /** 60 per minute per IP (the 'bag' throttle bucket). */
  @Post('bag/quote')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @UseGuards(ThrottlerGuard)
  @ThrottleBucket('bag')
  quote(@Body(new ZodPipe(bagQuoteSchema)) body: BagQuoteInput): Promise<{ lines: BagQuoteLine[]; subtotal: number }> {
    return this.bag.quote(body)
  }
}
