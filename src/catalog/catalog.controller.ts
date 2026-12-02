import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from '@nestjs/common'
import type { z } from 'zod'
import {
  attributeSchema,
  attributeUpdateSchema,
  brandSchema,
  brandUpdateSchema,
  categorySchema,
  categoryUpdateSchema,
  subcategorySchema,
  subcategoryUpdateSchema,
} from '../shared'
import type { AttributeDto, BrandDto, CategoryNode, SessionUser } from '../shared'
import { CurrentUser } from '../auth/current-user.decorator'
import { Auth } from '../auth/roles.decorator'
import { ZodPipe } from '../common/zod.pipe'
import { AttributesService } from './attributes.service'
import { BrandsService } from './brands.service'
import { CategoriesService } from './categories.service'

@Controller('catalog')
export class CatalogController {
  constructor(
    private readonly categories: CategoriesService,
    private readonly attributes: AttributesService,
    private readonly brands: BrandsService,
  ) {}

  // ---------- Categories ----------

  @Get('categories')
  @Auth('catalog.view')
  listCategories(): Promise<{ items: CategoryNode[] }> {
    return this.categories.list()
  }

  @Post('categories')
  @HttpCode(201)
  @Auth('catalog.edit')
  createCategory(
    @Body(new ZodPipe(categorySchema)) body: z.output<typeof categorySchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<CategoryNode> {
    return this.categories.create(body, actor)
  }

  @Patch('categories/:id')
  @Auth('catalog.edit')
  updateCategory(
    @Param('id') id: string,
    @Body(new ZodPipe(categoryUpdateSchema)) body: z.output<typeof categoryUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<CategoryNode> {
    return this.categories.update(id, body, actor)
  }

  @Delete('categories/:id')
  @HttpCode(204)
  @Auth('catalog.edit')
  async removeCategory(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    await this.categories.remove(id, actor)
  }

  // ---------- Subcategories ----------

  @Post('subcategories')
  @HttpCode(201)
  @Auth('catalog.edit')
  createSubcategory(
    @Body(new ZodPipe(subcategorySchema)) body: z.output<typeof subcategorySchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<CategoryNode> {
    return this.categories.createSubcategory(body, actor)
  }

  @Patch('subcategories/:id')
  @Auth('catalog.edit')
  updateSubcategory(
    @Param('id') id: string,
    @Body(new ZodPipe(subcategoryUpdateSchema)) body: z.output<typeof subcategoryUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<CategoryNode> {
    return this.categories.updateSubcategory(id, body, actor)
  }

  @Delete('subcategories/:id')
  @HttpCode(204)
  @Auth('catalog.edit')
  async removeSubcategory(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    await this.categories.removeSubcategory(id, actor)
  }

  // ---------- Attributes ----------

  @Get('categories/:id/attributes')
  @Auth('catalog.view')
  listAttributes(@Param('id') categoryId: string): Promise<{ items: AttributeDto[] }> {
    return this.attributes.list(categoryId)
  }

  @Post('attributes')
  @HttpCode(201)
  @Auth('catalog.edit')
  createAttribute(
    @Body(new ZodPipe(attributeSchema)) body: z.output<typeof attributeSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<AttributeDto> {
    return this.attributes.create(body, actor)
  }

  @Patch('attributes/:id')
  @Auth('catalog.edit')
  updateAttribute(
    @Param('id') id: string,
    @Body(new ZodPipe(attributeUpdateSchema)) body: z.output<typeof attributeUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<AttributeDto> {
    return this.attributes.update(id, body, actor)
  }

  @Delete('attributes/:id')
  @HttpCode(204)
  @Auth('catalog.edit')
  async removeAttribute(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    await this.attributes.remove(id, actor)
  }

  // ---------- Brands ----------

  @Get('brands')
  @Auth('catalog.view')
  listBrands(): Promise<{ items: BrandDto[] }> {
    return this.brands.list()
  }

  @Post('brands')
  @HttpCode(201)
  @Auth('catalog.edit')
  createBrand(@Body(new ZodPipe(brandSchema)) body: z.output<typeof brandSchema>, @CurrentUser() actor: SessionUser): Promise<BrandDto> {
    return this.brands.create(body, actor)
  }

  @Patch('brands/:id')
  @Auth('catalog.edit')
  updateBrand(
    @Param('id') id: string,
    @Body(new ZodPipe(brandUpdateSchema)) body: z.output<typeof brandUpdateSchema>,
    @CurrentUser() actor: SessionUser,
  ): Promise<BrandDto> {
    return this.brands.update(id, body, actor)
  }

  @Delete('brands/:id')
  @HttpCode(204)
  @Auth('catalog.edit')
  async removeBrand(@Param('id') id: string, @CurrentUser() actor: SessionUser): Promise<void> {
    await this.brands.remove(id, actor)
  }
}
