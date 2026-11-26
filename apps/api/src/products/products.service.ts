import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { haversineKm } from '../common/geo'
import { FundoBrancoLoteService } from '../uploads/fundo-branco-lote.service'
import { CreateProductDto } from './dto/create-product.dto'
import { CreateVariationDto } from './dto/create-variation.dto'

@Injectable()
export class ProductsService {
  constructor(
    private prisma: PrismaService,
    // Fundo branco obrigatório: foto que chegar sem tratar é processada no servidor.
    @Optional() private fundoBranco?: FundoBrancoLoteService,
  ) {}

  /**
   * Área de entrega do cliente: lojas aprovadas cujo raio de entrega alcança
   * onde ele está, com a distância de cada uma. Sem coordenadas → undefined
   * (lista tudo, como antes). Lista vazia = nenhuma loja entrega ali.
   */
  private async lojasNaArea(coords?: { lat: number; lng: number }) {
    if (!coords) return undefined
    const lojas = await this.prisma.store.findMany({
      where: { status: 'APPROVED', isDemo: false },
      select: { id: true, lat: true, lng: true, deliveryRadiusKm: true },
    })
    return lojas
      .map((l) => ({ id: l.id, km: haversineKm(coords.lat, coords.lng, l.lat, l.lng), raio: l.deliveryRadiusKm }))
      .filter((l) => l.km <= l.raio)
  }

  /**
   * Filtro de produtos para as lojas da área. Respeita também o limite de
   * distância do próprio produto (maxDeliveryKm; 0 ou vazio = sem limite),
   * igual à conferência feita ao fechar o pedido.
   */
  private filtroArea(lojas?: { id: string; km: number }[]): Prisma.ProductWhereInput {
    if (!lojas) return {}
    if (!lojas.length) return { id: { in: [] } }
    return {
      OR: lojas.map((l) => ({
        storeId: l.id,
        OR: [{ maxDeliveryKm: null }, { maxDeliveryKm: { lte: 0 } }, { maxDeliveryKm: { gte: l.km } }],
      })),
    }
  }

  /** Chamado depois de salvar foto: trata em segundo plano o que veio sem fundo branco. */
  private conferirFotos(dto: { imageUrl?: string | null; images?: string[] }) {
    if (dto.imageUrl || dto.images?.length) this.fundoBranco?.agendar()
  }

  // "Leve X Pague Y": só é válido com X > Y (e X ≥ 2). Se o cliente mexeu na promo
  // mas mandou algo inválido/incompleto, limpa (null) pra não gravar promoção quebrada.
  private normalizePromo(dto: Partial<CreateProductDto>) {
    const touched = dto.promoBuyQty !== undefined || dto.promoPayQty !== undefined
    if (!touched) return
    const b = dto.promoBuyQty, p = dto.promoPayQty
    if (b == null || p == null || b < 2 || p < 1 || b <= p) {
      dto.promoBuyQty = null
      dto.promoPayQty = null
    }
  }

  /**
   * Valida o preco "de" da oferta.
   *
   * Recusa em vez de corrigir calado: anunciar "de R$ 30 por R$ 30" e desconto
   * que nao existe, e o CDC (art. 37) trata isso como publicidade enganosa. O
   * lojista precisa saber que o valor nao entrou, e por que.
   *
   * `precoAtual` vem do dto na criacao e do produto salvo na edicao, porque numa
   * edicao parcial o basePrice pode nem vir no corpo.
   */
  private validarOferta(dto: Partial<CreateProductDto>, precoAtual: number | null) {
    if (dto.comparePrice === undefined) return
    // null ou 0 = tirar a oferta.
    if (dto.comparePrice === null || dto.comparePrice === 0) {
      dto.comparePrice = null
      return
    }
    if (precoAtual == null) {
      throw new BadRequestException(
        'Para criar uma oferta, o produto precisa ter um preco unico. Produtos com variacoes nao suportam preco "de".',
      )
    }
    if (dto.comparePrice <= precoAtual) {
      throw new BadRequestException(
        'O preco "de" precisa ser MAIOR que o preco atual — senao nao ha desconto para anunciar.',
      )
    }
  }

  async create(userId: string, storeId: string, dto: CreateProductDto) {
    const store = await this.prisma.store.findUnique({ where: { id: storeId } })
    if (!store) throw new NotFoundException('Store not found')
    if (store.userId !== userId) throw new ForbiddenException('Not your store')

    this.normalizePromo(dto)
    this.validarOferta(dto, dto.basePrice ?? null)
    const criado = await this.prisma.product.create({
      data: { ...dto, storeId, hasVariations: false },
      include: { category: true },
    })
    this.conferirFotos(dto)
    return criado
  }

  /** Janela dos "Destaques da Semana". Um numero so, facil de abrir para 15 ou
   *  30 dias se o volume de pedidos nao sustentar 7. */
  static readonly DESTAQUES_DIAS = 7

  async findPopular(limit = 12, dias?: number, coords?: { lat: number; lng: number }, demo = false) {
    // Conta de demonstração: sem trava de região e vendo a loja de demonstração.
    const area = await this.lojasNaArea(demo ? undefined : coords)
    if (area && !area.length) return []
    // Aggregate order items to find most-ordered products
    const topItems = await this.prisma.orderItem.groupBy({
      by: ['productId'],
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: 'desc' } },
      // Com janela, conta so pedido ENTREGUE: pedido cancelado nao e venda, e
      // deixa-lo pontuar deixaria a vitrine manipulavel por quem pede e cancela.
      ...(dias
        ? {
            where: {
              order: {
                status: 'DELIVERED' as const,
                createdAt: { gte: new Date(Date.now() - dias * 86_400_000) },
              },
            },
          }
        : {}),
      take: limit * 2, // fetch extra to account for inactive/unavailable
    })
    if (topItems.length === 0) return []

    const productIds = topItems.map(t => t.productId)
    const products = await this.prisma.product.findMany({
      where: {
        id: { in: productIds },
        isActive: true,
        blockedByAdmin: false,
        store: { status: 'APPROVED', ...(demo ? {} : { isDemo: false }) },
        ...this.filtroArea(area),
      },
      include: {
        category: { select: { id: true, name: true } },
        store: { select: { id: true, name: true, logoUrl: true, isOpen: true, prepTimeMin: true } },
        variations: { where: { isActive: true }, select: { price: true }, take: 1, orderBy: { price: 'asc' } },
      },
      take: limit,
    })

    // Re-sort by original ranking from orderItem aggregation
    const rankMap = new Map(topItems.map((t, i) => [t.productId, i]))
    return products
      .sort((a, b) => (rankMap.get(a.id) ?? 999) - (rankMap.get(b.id) ?? 999))
      .map(p => ({
        ...p,
        totalOrdered: topItems.find(t => t.productId === p.id)?._sum.quantity ?? 0,
        displayPrice: p.basePrice ?? p.variations[0]?.price ?? null,
      }))
  }

  /**
   * Ofertas Imperdíveis: quem tem preço "de" maior que o preço atual.
   *
   * O maior desconto vem primeiro. A comparação fica no banco (campo x campo),
   * porque filtrar em memória exigiria carregar o catálogo inteiro.
   */
  async findOffers(limit = 12, coords?: { lat: number; lng: number }, demo = false) {
    const area = await this.lojasNaArea(demo ? undefined : coords)
    if (area && !area.length) return []
    // Com área, o ranking já sai só das lojas que entregam ali (o limite por
    // produto é conferido no findMany abaixo, por isso pede alguns a mais).
    const naArea = area
      ? Prisma.sql`AND s.id IN (${Prisma.join(area.map((l) => l.id))})`
      : Prisma.empty
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT p.id
      FROM products p
      JOIN stores s ON s.id = p.store_id
      WHERE p.compare_price IS NOT NULL
        AND p.base_price IS NOT NULL
        AND p.compare_price > p.base_price
        AND p.is_active = true
        AND p.blocked_by_admin = false
        AND s.status = 'APPROVED'
        ${demo ? Prisma.empty : Prisma.sql`AND s.is_demo = false`}
        ${naArea}
      ORDER BY (p.compare_price - p.base_price) / p.compare_price DESC
      LIMIT ${area ? limit * 2 : limit}
    `
    if (ids.length === 0) return []

    const produtos = await this.prisma.product.findMany({
      where: { id: { in: ids.map(r => r.id) }, ...this.filtroArea(area) },
      include: {
        category: { select: { id: true, name: true } },
        store: { select: { id: true, name: true, logoUrl: true, isOpen: true, prepTimeMin: true } },
      },
    })

    // Preserva a ordem do ranking (findMany nao garante a ordem do IN).
    const pos = new Map(ids.map((r, i) => [r.id, i]))
    return produtos
      .sort((a, b) => (pos.get(a.id) ?? 999) - (pos.get(b.id) ?? 999))
      .slice(0, limit)
      .map(p => {
        const de = Number(p.comparePrice)
        const por = Number(p.basePrice)
        return { ...p, displayPrice: por, descontoPct: Math.round(((de - por) / de) * 100) }
      })
  }

  /**
   * Lista produtos de TODAS as lojas aprovadas — alimenta a home focada em itens.
   * Filtra por categoria (categoria da LOJA, many-to-many) e/ou busca no nome.
   * Ordena lojas abertas primeiro. Retorna preço de exibição (base ou menor variação).
   */
  async findAll(opts: {
    categoryId?: string; productCategoryId?: string; excludeId?: string; search?: string; limit?: number
    minPrice?: number; maxPrice?: number; minRating?: number; sort?: 'rating' | 'price_asc' | 'price_desc'
    /** Onde o cliente está: só lista produto de loja que entrega ali. */
    coords?: { lat: number; lng: number }
    /** Conta de demonstração: sem trava de região e vendo a loja de demonstração. */
    demo?: boolean
  }) {
    const { categoryId, productCategoryId, excludeId, search, minPrice, maxPrice, minRating, sort } = opts
    const area = await this.lojasNaArea(opts.demo ? undefined : opts.coords)
    if (area && !area.length) return []
    const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100)

    // Preço: casa se o preço-base OU alguma variação ativa estiver na faixa.
    const priceFilter = (minPrice != null || maxPrice != null)
      ? {
          OR: [
            { basePrice: { gte: minPrice, lte: maxPrice } },
            { variations: { some: { isActive: true, price: { gte: minPrice, lte: maxPrice } } } },
          ],
        }
      : {}

    const orderBy =
      sort === 'rating'     ? [{ store: { rating: { sort: 'desc', nulls: 'last' } } }, { name: 'asc' }]
      : sort === 'price_asc'  ? [{ basePrice: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }]
      : sort === 'price_desc' ? [{ basePrice: { sort: 'desc', nulls: 'last' } }, { name: 'asc' }]
      : [{ store: { isOpen: 'desc' } }, { name: 'asc' }]

    const products = await this.prisma.product.findMany({
      where: {
        isActive: true,
        blockedByAdmin: false,
        ...(excludeId ? { id: { not: excludeId } } : {}),
        ...(productCategoryId ? { categoryId: productCategoryId } : {}),
        store: {
          status: 'APPROVED',
          ...(opts.demo ? {} : { isDemo: false }),
          ...(categoryId ? { categories: { some: { id: categoryId } } } : {}),
          ...(minRating != null ? { rating: { gte: minRating } } : {}),
        },
        ...(search ? { name: { contains: search, mode: 'insensitive' } } : {}),
        // AND: o filtro de preço e o de área usam OR cada um; espalhados, um apagaria o outro.
        AND: [priceFilter, this.filtroArea(area)],
      },
      include: {
        store: { select: { id: true, name: true, logoUrl: true, isOpen: true, prepTimeMin: true, rating: true, reviewCount: true } },
        variations: { where: { isActive: true }, select: { price: true }, take: 1, orderBy: { price: 'asc' } },
      },
      orderBy: orderBy as any,
      take: limit,
    })

    return products.map((p) => ({
      ...p,
      displayPrice: p.basePrice ?? p.variations[0]?.price ?? null,
    }))
  }

  async findByStore(storeId: string) {
    // Só expõe catálogo de loja APROVADA (evita enumeração de lojas pendentes/suspensas).
    const store = await this.prisma.store.findUnique({ where: { id: storeId }, select: { status: true } })
    if (!store || store.status !== 'APPROVED') return []

    return this.prisma.product.findMany({
      where: { storeId, isActive: true, blockedByAdmin: false },
      include: {
        category: true,
        variations: { where: { isActive: true } },
      },
      orderBy: { name: 'asc' },
    })
  }

  async findMy(userId: string) {
    const store = await this.prisma.store.findUnique({ where: { userId } })
    if (!store) return []

    return this.prisma.product.findMany({
      where: { storeId: store.id },
      include: {
        category: true,
        variations: { where: { isActive: true } },
      },
      orderBy: { name: 'asc' },
    })
  }

  async findById(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
        variations: { where: { isActive: true } },
      },
    })
    if (!product) throw new NotFoundException('Product not found')

    // Não existe avaliação por item — a "nota do produto" é a média das
    // avaliações da loja nos pedidos que continham este produto.
    const orders = await this.prisma.orderItem.findMany({
      where: { productId: id },
      select: { orderId: true },
      distinct: ['orderId'],
    })
    const orderIds = orders.map((o) => o.orderId)
    const agg = orderIds.length
      ? await this.prisma.review.aggregate({
          where: { orderId: { in: orderIds } },
          _avg: { rating: true },
          _count: { rating: true },
        })
      : null

    // "X pessoas compraram" — clientes distintos com pedido ENTREGUE contendo
    // este produto (não é soma de unidades, é gente diferente que já recebeu).
    const buyers = await this.prisma.order.findMany({
      where: { status: 'DELIVERED', items: { some: { productId: id } } },
      select: { userId: true },
      distinct: ['userId'],
    })

    return {
      ...product,
      avgRating: agg?._avg.rating ?? null,
      reviewCount: agg?._count.rating ?? 0,
      soldCount: buyers.length,
    }
  }

  async update(userId: string, productId: string, dto: Partial<CreateProductDto>) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { store: true },
    })
    if (!product) throw new NotFoundException('Product not found')
    if (product.store.userId !== userId) throw new ForbiddenException('Not your product')

    this.normalizePromo(dto)
    this.validarOferta(dto, dto.basePrice ?? (product.basePrice ? Number(product.basePrice) : null))
    const atualizado = await this.prisma.product.update({
      where: { id: productId },
      data: dto,
      include: { category: true },
    })
    this.conferirFotos(dto)
    return atualizado
  }

  async toggleActive(userId: string, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { store: true },
    })
    if (!product) throw new NotFoundException('Product not found')
    if (product.store.userId !== userId) throw new ForbiddenException('Not your product')

    return this.prisma.product.update({
      where: { id: productId },
      data: { isActive: !product.isActive },
      select: { id: true, isActive: true },
    })
  }

  async remove(userId: string, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { store: true },
    })
    if (!product) throw new NotFoundException('Product not found')
    if (product.store.userId !== userId) throw new ForbiddenException('Not your product')

    return this.prisma.product.update({
      where: { id: productId },
      data: { isActive: false },
    })
  }

  async addVariation(userId: string, productId: string, dto: CreateVariationDto) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { store: true },
    })
    if (!product) throw new NotFoundException('Product not found')
    if (product.store.userId !== userId) throw new ForbiddenException('Not your product')

    const [variation] = await this.prisma.$transaction([
      this.prisma.productVariation.create({ data: { ...dto, productId } }),
      ...(product.hasVariations
        ? []
        : [this.prisma.product.update({ where: { id: productId }, data: { hasVariations: true } })]),
    ])

    return variation
  }

  async getVariations(userId: string, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { store: true },
    })
    if (!product) throw new NotFoundException('Product not found')
    if (product.store.userId !== userId) throw new ForbiddenException('Not your product')

    return this.prisma.productVariation.findMany({
      where: { productId },
      orderBy: { createdAt: 'asc' },
    })
  }

  async updateVariation(userId: string, variationId: string, dto: CreateVariationDto) {
    const variation = await this.prisma.productVariation.findUnique({
      where: { id: variationId },
      include: { product: { include: { store: true } } },
    })
    if (!variation) throw new NotFoundException('Variation not found')
    if (variation.product.store.userId !== userId) throw new ForbiddenException('Not your product')

    return this.prisma.productVariation.update({
      where: { id: variationId },
      data: dto,
    })
  }

  async toggleVariation(userId: string, variationId: string) {
    const variation = await this.prisma.productVariation.findUnique({
      where: { id: variationId },
      include: { product: { include: { store: true } } },
    })
    if (!variation) throw new NotFoundException('Variation not found')
    if (variation.product.store.userId !== userId) throw new ForbiddenException('Not your product')

    return this.prisma.productVariation.update({
      where: { id: variationId },
      data: { isActive: !variation.isActive },
      select: { id: true, isActive: true },
    })
  }

  async removeVariation(userId: string, variationId: string) {
    const variation = await this.prisma.productVariation.findUnique({
      where: { id: variationId },
      include: { product: { include: { store: true } } },
    })
    if (!variation) throw new NotFoundException('Variation not found')
    if (variation.product.store.userId !== userId) throw new ForbiddenException('Not your product')

    const productId = variation.productId
    await this.prisma.productVariation.delete({ where: { id: variationId } })

    const remaining = await this.prisma.productVariation.count({ where: { productId } })
    if (remaining === 0) {
      await this.prisma.product.update({ where: { id: productId }, data: { hasVariations: false } })
    }

    return { deleted: true }
  }

  async duplicate(userId: string, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { store: true, variations: true },
    })
    if (!product) throw new NotFoundException('Product not found')
    if (product.store.userId !== userId) throw new ForbiddenException('Not your product')

    const { id: _id, createdAt: _c, updatedAt: _u, store: _s, variations, ...data } = product as any
    const newProduct = await this.prisma.product.create({
      data: { ...data, name: `${product.name} (cópia)`, isActive: false },
      include: { category: true },
    })

    if (variations.length > 0) {
      await this.prisma.productVariation.createMany({
        data: variations.map(({ id: _vid, createdAt: _vc, productId: _pid, ...v }: any) => ({
          ...v, productId: newProduct.id,
        })),
      })
      await this.prisma.product.update({ where: { id: newProduct.id }, data: { hasVariations: true } })
    }

    return { ...newProduct, hasVariations: variations.length > 0 }
  }

  async bulkToggle(userId: string, productIds: string[], active: boolean) {
    const store = await this.prisma.store.findUnique({ where: { userId } })
    if (!store) throw new ForbiddenException()

    await this.prisma.product.updateMany({
      where: { id: { in: productIds }, storeId: store.id },
      data: { isActive: active },
    })
    return { updated: productIds.length, isActive: active }
  }

  async bulkUpdate(userId: string, productIds: string[], data: {
    basePrice?: number
    stock?: number
    isActive?: boolean
  }) {
    const store = await this.prisma.store.findUnique({ where: { userId } })
    if (!store) throw new ForbiddenException()

    const updateData: Record<string, any> = {}
    if (data.basePrice !== undefined) updateData.basePrice = data.basePrice
    if (data.stock !== undefined) updateData.stock = data.stock
    if (data.isActive !== undefined) updateData.isActive = data.isActive

    const result = await this.prisma.product.updateMany({
      where: { id: { in: productIds }, storeId: store.id },
      data: updateData,
    })
    return { updated: result.count }
  }
}
