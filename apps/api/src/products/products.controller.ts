import { Body, Controller, Delete, Get, Param, Patch, Post, UseGuards, Query } from '@nestjs/common'
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { Roles } from '../common/decorators/roles.decorator'
import { CurrentUser } from '../common/decorators/current-user.decorator'
import { coordsDaQuery } from '../common/geo'
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard'
import { ProductsService } from './products.service'
import { CreateProductDto } from './dto/create-product.dto'
import { CreateVariationDto } from './dto/create-variation.dto'
import { BulkToggleDto, BulkUpdateDto } from './dto/bulk-product.dto'

/** Clamp do limite: vira `take` no Prisma; sem teto seria DoS, e NaN viraria 500. */
function clampLimit(limit?: string, padrao = 12, teto = 50) {
  const n = parseInt(limit ?? '', 10)
  return Math.min(Math.max(1, Number.isFinite(n) ? n : padrao), teto)
}

@Controller('products')
export class ProductsController {
  constructor(private readonly productsService: ProductsService) {}

  @UseGuards(OptionalJwtAuthGuard)
  @Get('popular')
  getPopular(@CurrentUser() user: any, @Query('limit') limit?: string, @Query('userLat') lat?: string, @Query('userLng') lng?: string) {
    // Clamp: limit vira `take` no Prisma; sem teto/validação seria DoS (e NaN → 500).
    const n = parseInt(limit ?? '', 10)
    const safeLimit = Math.min(Math.max(1, Number.isFinite(n) ? n : 12), 50)
    return this.productsService.findPopular(safeLimit, undefined, coordsDaQuery(lat, lng), !!user?.isDemo)
  }

  /** Ofertas Imperdiveis da home: quem tem preco "de" maior que o atual. */
  @UseGuards(OptionalJwtAuthGuard)
  @Get('offers')
  getOffers(@CurrentUser() user: any, @Query('limit') limit?: string, @Query('userLat') lat?: string, @Query('userLng') lng?: string) {
    return this.productsService.findOffers(clampLimit(limit), coordsDaQuery(lat, lng), !!user?.isDemo)
  }

  /** Destaques da Semana: mais vendidos na janela de ProductsService.DESTAQUES_DIAS.
   *  Devolve lista vazia quando nao houve venda — a home esconde a secao. */
  @UseGuards(OptionalJwtAuthGuard)
  @Get('highlights')
  getHighlights(@CurrentUser() user: any, @Query('limit') limit?: string, @Query('userLat') lat?: string, @Query('userLng') lng?: string) {
    return this.productsService.findPopular(clampLimit(limit), ProductsService.DESTAQUES_DIAS, coordsDaQuery(lat, lng), !!user?.isDemo)
  }

  // Listagem geral de produtos (home focada em itens). Filtra por categoria da loja e busca.
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  findAll(
    @CurrentUser() user: any,
    @Query('categoryId') categoryId?: string,
    // Categoria do PRÓPRIO produto (ex.: "Luvas") — diferente de categoryId,
    // que é a categoria da LOJA (ex.: "Informática"). Usado pra sugestão de
    // produtos parecidos entre lojas diferentes na página de produto.
    @Query('productCategoryId') productCategoryId?: string,
    @Query('excludeId') excludeId?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
    @Query('minRating') minRating?: string,
    @Query('sort') sort?: string,
    // Onde o cliente está (GPS): só produtos de lojas que entregam ali.
    @Query('userLat') userLat?: string,
    @Query('userLng') userLng?: string,
  ) {
    const n = parseInt(limit ?? '', 10)
    const min = parseFloat(minPrice ?? '')
    const max = parseFloat(maxPrice ?? '')
    const rating = parseFloat(minRating ?? '')
    const validSort = sort === 'rating' || sort === 'price_asc' || sort === 'price_desc' ? sort : undefined
    return this.productsService.findAll({
      categoryId: categoryId || undefined,
      productCategoryId: productCategoryId || undefined,
      excludeId: excludeId || undefined,
      search: search?.trim() || undefined,
      limit: Number.isFinite(n) ? n : undefined,
      minPrice: Number.isFinite(min) ? min : undefined,
      maxPrice: Number.isFinite(max) ? max : undefined,
      minRating: Number.isFinite(rating) ? rating : undefined,
      sort: validSort,
      coords: coordsDaQuery(userLat, userLng),
      demo: !!user?.isDemo,
    })
  }

  @Get('store/:storeId')
  findByStore(@Param('storeId') storeId: string) {
    return this.productsService.findByStore(storeId)
  }

  // Must be before :id to avoid route conflict
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my')
  findMy(@CurrentUser() user: any) {
    return this.productsService.findMy(user.sub)
  }

  // Must be before :id to avoid route conflict
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('variations/:variationId/toggle')
  toggleVariation(@CurrentUser() user: any, @Param('variationId') variationId: string) {
    return this.productsService.toggleVariation(user.sub, variationId)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('variations/:variationId')
  updateVariation(
    @CurrentUser() user: any,
    @Param('variationId') variationId: string,
    @Body() dto: CreateVariationDto,
  ) {
    return this.productsService.updateVariation(user.sub, variationId, dto)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Delete('variations/:variationId')
  removeVariation(@CurrentUser() user: any, @Param('variationId') variationId: string) {
    return this.productsService.removeVariation(user.sub, variationId)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get(':id/variations')
  getVariations(@CurrentUser() user: any, @Param('id') id: string) {
    return this.productsService.getVariations(user.sub, id)
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.productsService.findById(id)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post('store/:storeId')
  create(
    @CurrentUser() user: any,
    @Param('storeId') storeId: string,
    @Body() dto: CreateProductDto,
  ) {
    return this.productsService.create(user.sub, storeId, dto)
  }

  // Must be before :id to avoid NestJS matching :id = 'toggle'
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch(':id/toggle')
  toggleActive(@CurrentUser() user: any, @Param('id') id: string) {
    return this.productsService.toggleActive(user.sub, id)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch(':id')
  update(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: CreateProductDto,
  ) {
    return this.productsService.update(user.sub, id, dto)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Delete(':id')
  remove(@CurrentUser() user: any, @Param('id') id: string) {
    return this.productsService.remove(user.sub, id)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post(':id/variations')
  addVariation(
    @CurrentUser() user: any,
    @Param('id') id: string,
    @Body() dto: CreateVariationDto,
  ) {
    return this.productsService.addVariation(user.sub, id, dto)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post(':id/duplicate')
  duplicate(@CurrentUser() user: any, @Param('id') id: string) {
    return this.productsService.duplicate(user.sub, id)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('bulk/toggle')
  bulkToggle(@CurrentUser() user: any, @Body() body: BulkToggleDto) {
    return this.productsService.bulkToggle(user.sub, body.productIds, body.active)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('bulk/update')
  bulkUpdate(@CurrentUser() user: any, @Body() body: BulkUpdateDto) {
    const { productIds, ...data } = body
    return this.productsService.bulkUpdate(user.sub, productIds, data)
  }
}
