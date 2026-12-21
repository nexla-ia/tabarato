import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Cron, CronExpression } from '@nestjs/schedule'
import { DeliveryStatus } from '@prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import { PushService } from '../common/push.service'
import { WalletService, hideReversedWithdrawals } from '../wallet/wallet.service'
import { NotificationsService } from '../notifications/notifications.service'
import { LoyaltyService } from '../loyalty/loyalty.service'
import { MpOauthService } from '../payments/mp-oauth.service'
import { AsaasService } from '../payments/asaas.service'
import { PlatformSettingsService } from '../settings/platform-settings.service'
import { DeliveryMatchingService } from './delivery-matching.service'
import { DeliveryGateway } from './delivery.gateway'
import { CreateCourierDto } from './dto/create-courier.dto'
import { UpdateLocationDto } from './dto/update-location.dto'
import { UploadsService } from '../uploads/uploads.service'

/** Distância em metros entre dois pontos (Haversine). */
function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000 // raio da Terra em metros
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.asin(Math.sqrt(a))
}

// Raio máximo (metros) em que uma entrega aberta é visível/aceitável pelo entregador
// no poll. Limita a exposição de endereço de cliente e evita aceite de longe.
const AVAILABLE_RADIUS_M = 10000 // 10 km

// Rondônia (Vilhena) é UTC-4 (Amazon Time, sem horário de verão). O servidor roda
// em UTC no Railway, então "início do dia" precisa ser o meia-noite LOCAL, senão as
// entregas das 20h–24h locais caíam no dia seguinte no "ganho de hoje".
const BUSINESS_TZ_OFFSET_MS = -4 * 60 * 60 * 1000
function startOfBusinessDay(): Date {
  const local = new Date(Date.now() + BUSINESS_TZ_OFFSET_MS)
  local.setUTCHours(0, 0, 0, 0)
  return new Date(local.getTime() - BUSINESS_TZ_OFFSET_MS)
}

function soDigitos(v: unknown): string | null {
  const d = String(v ?? '').replace(/\D/g, '')
  return d || null
}

@Injectable()
export class CouriersService {
  private readonly logger = new Logger(CouriersService.name)

  constructor(
    private prisma: PrismaService,
    private push: PushService,
    private wallet: WalletService,
    private notifications: NotificationsService,
    private loyalty: LoyaltyService,
    private config: ConfigService,
    private mpOauth: MpOauthService,
    private asaas: AsaasService,
    private uploads: UploadsService,
    private settings: PlatformSettingsService,
    @Optional() private matching: DeliveryMatchingService,
    @Optional() private gateway: DeliveryGateway,
  ) {}

  /**
   * Raio (em metros) da cerca geográfica para confirmar entrega. O entregador
   * precisa estar a até esse raio do endereço do cliente para finalizar.
   * Default 300m. Defina DELIVERY_GEOFENCE_METERS=0 para desativar.
   */
  private get geofenceMeters(): number {
    const raw = this.config.get<string>('DELIVERY_GEOFENCE_METERS')
    if (raw === undefined || raw === '') return 300
    const v = Number(raw)
    return Number.isFinite(v) && v > 0 ? v : 0
  }

  /** Marketplace ativo (split) quando as credenciais MP existem. */
  private get marketplaceOn(): boolean {
    return Boolean(
      this.config.get<string>('MERCADO_PAGO_CLIENT_ID') &&
      this.config.get<string>('MERCADO_PAGO_CLIENT_SECRET') &&
      this.config.get<string>('MERCADO_PAGO_REDIRECT_URI'),
    )
  }

  async register(userId: string, dto: CreateCourierDto) {
    const existing = await this.prisma.courier.findUnique({ where: { userId } })
    if (existing) throw new ConflictException('Você já tem um cadastro de entregador.')

    // CPF/CNH são únicos: sem checar aqui, um duplicado estourava P2002 → 500
    // "Internal server error". Devolve mensagem clara (409).
    const dup = await this.prisma.courier.findFirst({
      where: { OR: [{ cpf: dto.cpf }, { cnh: dto.cnh }] },
      select: { cpf: true, cnh: true },
    })
    if (dup) {
      const campo = dup.cpf === dto.cpf ? 'CPF' : 'CNH'
      throw new ConflictException(`Este ${campo} já está cadastrado em outra conta de entregador.`)
    }

    try {
      // acceptedTerms não é coluna — separa e grava o timestamp do aceite.
      const { acceptedTerms, ...data } = dto
      return await this.prisma.courier.create({
        data: { ...data, userId, termsAcceptedAt: acceptedTerms ? new Date() : null },
      })
    } catch (err: any) {
      // Corrida entre cadastros simultâneos com o mesmo CPF/CNH.
      if (err?.code === 'P2002') {
        throw new ConflictException('CPF ou CNH já cadastrado em outra conta de entregador.')
      }
      this.logger.error(`register courier falhou (user ${userId})`, err)
      throw err
    }
  }

  async findMe(userId: string) {
    const courier = await this.prisma.courier.findUnique({
      where: { userId },
      include: { user: { select: { name: true, email: true, phone: true } } },
    })
    if (!courier) throw new NotFoundException('Courier profile not found')
    return this.withSignedDocs(courier)
  }

  /**
   * Troca os PATHs privados dos documentos por signed URLs exibíveis (o próprio
   * entregador ver o que enviou). O campo guarda o path, não uma URL pública.
   */
  private async withSignedDocs<T extends {
    cnhPhotoUrl?: string | null; identityPhotoUrl?: string | null; vehicleDocPhotoUrl?: string | null
  }>(courier: T): Promise<T> {
    const signed = await this.uploads.signDocuments([
      courier.cnhPhotoUrl, courier.identityPhotoUrl, courier.vehicleDocPhotoUrl,
    ])
    return {
      ...courier,
      cnhPhotoUrl: courier.cnhPhotoUrl ? signed[courier.cnhPhotoUrl] ?? null : null,
      identityPhotoUrl: courier.identityPhotoUrl ? signed[courier.identityPhotoUrl] ?? null : null,
      vehicleDocPhotoUrl: courier.vehicleDocPhotoUrl ? signed[courier.vehicleDocPhotoUrl] ?? null : null,
    }
  }

  /**
   * Reenvio de documento reprovado: reprovar 1 doc marca a conta como REJECTED;
   * aqui o entregador manda a nova foto, o status daquele doc volta a "pendente"
   * (null) e a conta volta a PENDING pra nova análise. Não mexe em conta já
   * APPROVED (não teria doc reprovado a corrigir).
   */
  async resubmitDocument(userId: string, document: 'cnh' | 'identity' | 'vehicle', url: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')
    if (courier.status === 'APPROVED') {
      throw new BadRequestException('Sua conta já está aprovada — não há documento a reenviar.')
    }
    const path = (url ?? '').trim()
    if (!path) throw new BadRequestException('Envie o documento.')

    const fieldMap = {
      cnh:      { photo: 'cnhPhotoUrl',        status: 'cnhStatus' },
      identity: { photo: 'identityPhotoUrl',   status: 'identityStatus' },
      vehicle:  { photo: 'vehicleDocPhotoUrl', status: 'vehicleDocStatus' },
    } as const
    const f = fieldMap[document]

    const data: Record<string, any> = { status: 'PENDING' }
    data[f.photo] = path
    data[f.status] = null // volta a "não analisado" → some do "reprovado"

    const updated = await this.prisma.courier.update({ where: { id: courier.id }, data })
    return this.withSignedDocs(updated)
  }

  async updateLocation(userId: string, dto: UpdateLocationDto) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')

    const updated = await this.prisma.courier.update({
      where: { id: courier.id },
      data: { currentLat: dto.lat, currentLng: dto.lng },
      select: { id: true, currentLat: true, currentLng: true, updatedAt: true },
    })

    // Broadcast live position to consumers watching this courier's active delivery
    if (this.gateway) {
      const activeDelivery = await this.prisma.delivery.findFirst({
        where: {
          courierId: courier.id,
          status: { notIn: ['SEARCHING_COURIER', 'DELIVERED', 'FAILED'] },
        },
        select: { orderId: true },
      })
      if (activeDelivery) {
        this.gateway.broadcastPosition(activeDelivery.orderId, dto.lat, dto.lng)
      }
    }

    return updated
  }

  async toggleOnline(userId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')

    return this.prisma.courier.update({
      where: { id: courier.id },
      data: { isOnline: !courier.isOnline },
      select: { id: true, isOnline: true },
    })
  }

  async findAvailable() {
    return this.prisma.courier.findMany({
      where: { isOnline: true, status: 'APPROVED' },
      include: { user: { select: { name: true, phone: true } } },
    })
  }

  async findMyDeliveries(userId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')

    const deliveries = await this.prisma.delivery.findMany({
      where: {
        courierId: courier.id,
        status: { notIn: ['SEARCHING_COURIER', 'DELIVERED', 'FAILED'] },
      },
      include: {
        order: {
          include: {
            store: { select: { name: true, lat: true, lng: true } },
            address: { select: { street: true, number: true, district: true, lat: true, lng: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })
    // Nunca expor o código de entrega ao entregador (anti-fraude).
    for (const d of deliveries) if ((d as any).order) (d as any).order.deliveryCode = null
    return deliveries
  }

  async findAvailableDeliveries(userId: string) {
    // Só entregador APROVADO e ONLINE, com localização conhecida, vê entregas — elas
    // expõem endereço do cliente (PII). Sem isso, qualquer aprovado enumeraria o
    // endereço de TODOS os pedidos abertos da plataforma.
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')
    if (courier.status !== 'APPROVED' || !courier.isOnline) return []
    if (courier.currentLat == null || courier.currentLng == null) return []

    // Já tem uma entrega ATIVA? Não oferta novas — só pode 1 por vez, e o aceite daria
    // 409. Isto mata o loop de "outro entregador pegou" que voltava a aparecer.
    const activeCount = await this.prisma.delivery.count({
      where: { courierId: courier.id, status: { notIn: ['SEARCHING_COURIER', 'DELIVERED', 'FAILED'] } },
    })
    if (activeCount > 0) return []

    const deliveries = await this.prisma.delivery.findMany({
      where: {
        courierId: null,
        status: 'SEARCHING_COURIER',
        matchingExpired: false, // busca expirada → só volta se a loja reanunciar
        // Não mostra corridas que ESTE entregador já recusou.
        NOT: { refusedCourierIds: { has: courier.id } },
        // Não mostra corridas de pedidos já cancelados/entregues (entregas órfãs).
        order: { status: { notIn: ['CANCELLED', 'DELIVERED'] } },
      },
      include: {
        order: {
          // SELECT explícito: antes do aceite só expõe o mínimo. Com `include` sem
          // select o pedido inteiro vazava (notes com PII do cliente — "apto 501,
          // ligar 9xxxx" —, total, userId, paymentId). Número/coords do endereço e
          // o deliveryCode NÃO entram aqui; endereço completo só em findMyDeliveries.
          select: {
            store: { select: { name: true, lat: true, lng: true } },
            address: { select: { street: true, district: true } },
          },
        },
      },
      orderBy: { createdAt: 'asc' },
    })

    // Só entregas cuja LOJA está dentro do raio da posição atual do entregador.
    const nearby = deliveries.filter((d) => {
      const s = (d as any).order?.store
      if (s?.lat == null || s?.lng == null) return false
      return distanceMeters(courier.currentLat!, courier.currentLng!, s.lat, s.lng) <= AVAILABLE_RADIUS_M
    })
    return nearby
  }

  async acceptDelivery(userId: string, deliveryId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier not found')
    // Entregador suspenso/pendente não pode aceitar entregas
    if (courier.status !== 'APPROVED') {
      throw new ForbiddenException('Sua conta de entregador ainda não está aprovada.')
    }
    // Precisa estar ONLINE e com localização (o online/offline deixa de ser decorativo).
    if (!courier.isOnline) throw new ForbiddenException('Fique online para aceitar entregas.')
    if (courier.currentLat == null || courier.currentLng == null) {
      throw new ForbiddenException('Ative sua localização para aceitar entregas.')
    }

    // UMA entrega ativa por vez: sem isso o entregador podia aceitar várias corridas
    // simultâneas, deixando clientes esperando um motoboy que já está em outra rota.
    const activeCount = await this.prisma.delivery.count({
      where: { courierId: courier.id, status: { notIn: ['SEARCHING_COURIER', 'DELIVERED', 'FAILED'] } },
    })
    if (activeCount > 0) {
      throw new ConflictException('Finalize a entrega atual antes de aceitar outra.')
    }

    // Não aceitar entrega FORA do raio (o poll já filtra, mas isto blinda a chamada direta).
    const target = await this.prisma.delivery.findUnique({
      where: { id: deliveryId },
      include: { order: { include: { store: { select: { lat: true, lng: true } } } } },
    })
    if (!target || target.courierId || target.status !== 'SEARCHING_COURIER') {
      throw new ConflictException('Esta entrega já foi aceita por outro entregador.')
    }
    const st = (target as any).order?.store
    if (st?.lat != null && st?.lng != null &&
        distanceMeters(courier.currentLat, courier.currentLng, st.lat, st.lng) > AVAILABLE_RADIUS_M) {
      throw new ForbiddenException('Esta entrega está fora do seu raio de atuação.')
    }

    // Atomic update: only succeeds if delivery is still unassigned (prevents TOCTOU race)
    const result = await this.prisma.delivery.updateMany({
      where: { id: deliveryId, courierId: null, status: 'SEARCHING_COURIER' },
      data: { courierId: courier.id, status: 'COURIER_HEADING_TO_STORE' },
    })

    if (result.count === 0) {
      throw new ConflictException('Esta entrega já foi aceita por outro entregador.')
    }

    // CLAIM-THEN-VERIFY: o count() acima é pré-checagem (caminho normal), mas dois
    // aceites concorrentes em entregas DIFERENTES poderiam passar os dois. Depois de
    // reivindicar, reconta as entregas ativas deste entregador; se ficou com mais de
    // uma, devolve ESTA ao pool e recusa — garante no máximo 1 ativa por entregador.
    const activeAfter = await this.prisma.delivery.count({
      where: { courierId: courier.id, status: { notIn: ['SEARCHING_COURIER', 'DELIVERED', 'FAILED'] } },
    })
    if (activeAfter > 1) {
      await this.prisma.delivery.updateMany({
        where: { id: deliveryId, courierId: courier.id, status: 'COURIER_HEADING_TO_STORE' },
        data: { courierId: null, status: 'SEARCHING_COURIER' },
      })
      throw new ConflictException('Finalize a entrega atual antes de aceitar outra.')
    }

    // Cancel auto-match timer — delivery is taken
    this.matching?.cancelMatching(deliveryId)

    // Avisa CLIENTE e LOJA que um entregador assumiu a corrida (push + sino). A tela do
    // pedido também reflete pelo poll, mas o aviso na hora melhora muito a experiência.
    try {
      const ord = await this.prisma.order.findUnique({
        where: { id: target.orderId },
        select: {
          id: true, userId: true,
          user: { select: { pushToken: true } },
          store: { select: { userId: true, user: { select: { pushToken: true } } } },
        },
      })
      if (ord) {
        const short = ord.id.slice(0, 8)
        if (ord.user?.pushToken) this.push.send(ord.user.pushToken, '🛵 Entregador a caminho!', 'Um entregador aceitou seu pedido e está indo até a loja.', { orderId: ord.id })
        this.notifications.create(ord.userId, 'ORDER_UPDATE', '🛵 Entregador a caminho!', `Pedido #${short}: um entregador aceitou sua entrega.`, { orderId: ord.id }).catch(() => {})
        if (ord.store?.user?.pushToken) this.push.send(ord.store.user.pushToken, '🛵 Entregador a caminho', 'Um entregador vai retirar este pedido.', { orderId: ord.id })
        if (ord.store?.userId) this.notifications.create(ord.store.userId, 'ORDER_UPDATE', '🛵 Entregador a caminho', `Pedido #${short}: entregador a caminho da loja.`, { orderId: ord.id }).catch(() => {})
      }
    } catch (err) {
      this.logger.warn('Falha ao notificar aceite de entrega', err as any)
    }

    return this.prisma.delivery.findUnique({ where: { id: deliveryId } })
  }

  /** O entregador RECUSA a corrida — fica registrado pra ele NÃO receber a oferta de novo. */
  async refuseDelivery(userId: string, deliveryId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId }, select: { id: true } })
    if (!courier) throw new NotFoundException('Courier not found')
    await this.prisma.delivery.updateMany({
      where: { id: deliveryId, status: 'SEARCHING_COURIER', NOT: { refusedCourierIds: { has: courier.id } } },
      data: { refusedCourierIds: { push: courier.id } },
    })
    return { refused: true }
  }

  async findWallet(userId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')
    const wallet = await this.wallet.findByOwner(courier.id, 'COURIER')
    return { ...wallet, transactions: hideReversedWithdrawals((wallet as any).transactions ?? []) }
  }

  /** Stats da home do entregador: entregas e ganhos de hoje + avaliação. */
  async getStats(userId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')

    const start = startOfBusinessDay()
    const today = await this.prisma.delivery.findMany({
      // Só entregas de pedidos PAGOS entram no ganho do dia — antes uma entrega
      // finalizada de pedido não pago (ou estornado) inflava o "ganho de hoje"
      // sem que o valor tivesse caído de fato na carteira.
      where: {
        courierId: courier.id, status: 'DELIVERED', deliveredAt: { gte: start },
        order: { payment: { status: 'PAID' } },
      },
      select: { courierFee: true },
    })
    const todayCount = today.length
    const todayEarnings = today.reduce((s, d) => s + Number(d.courierFee), 0)
    return { todayCount, todayEarnings, rating: courier.rating }
  }

  async findDeliveryHistory(userId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier profile not found')

    return this.prisma.delivery.findMany({
      where: { courierId: courier.id, status: 'DELIVERED' },
      include: {
        order: {
          include: {
            store: { select: { name: true } },
            address: { select: { street: true, number: true, district: true, city: true } },
          },
        },
      },
      orderBy: { deliveredAt: 'desc' },
    })
  }

  async requestWithdrawal(userId: string, amount: number) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier not found')
    // Entregador suspenso/reprovado não pode SACAR (o dinheiro pode até acumular
    // na carteira enquanto ele finaliza corridas já aceitas, mas fica travado até
    // a conta voltar a APPROVED — recheque explícito, o ownership sozinho não basta).
    if (courier.status !== 'APPROVED') {
      throw new ForbiddenException('Sua conta está suspensa. O saque fica indisponível até a regularização.')
    }
    if (!courier.pixKey) throw new BadRequestException('Cadastre sua chave PIX antes de solicitar o saque.')

    // Idempotência anti duplo-envio: se já houver um saque em andamento recente,
    // recusa (o app pode disparar 2x num toque duplo → antes virava 2 transferências).
    const inFlight = await this.prisma.withdrawal.findFirst({
      where: { courierId: courier.id, status: { in: ['PENDING', 'PROCESSING'] }, createdAt: { gte: new Date(Date.now() - 20_000) } },
    })
    if (inFlight) throw new ConflictException('Você já tem um saque em andamento. Aguarde a confirmação.')

    // 1) Cria o saque (PENDING) pra ter um id determinístico — o ref do débito e do
    //    estorno derivam dele (saque-<id> / estorno-saque-<id>), o que permite
    //    esconder o par no extrato quando o saque falha.
    const withdrawal = await this.prisma.withdrawal.create({
      data: {
        ownerType: 'COURIER',
        ownerId: courier.id,
        courierId: courier.id,
        amount,
        pixKey: courier.pixKey,
        pixKeyType: courier.pixKeyType,
        status: 'PENDING',
      },
    })
    const ref = `saque-${withdrawal.id}`

    // 2) Debita a carteira (atômico, barra saldo insuficiente). Se faltar saldo,
    //    remove o saque órfão e propaga o erro. O dinheiro fica "reservado"; se o
    //    PIX falhar depois, estornamos.
    try {
      await this.wallet.debit(courier.id, 'COURIER', amount, `Saque via PIX (${courier.pixKey})`, ref)
    } catch (err) {
      await this.prisma.withdrawal.delete({ where: { id: withdrawal.id } }).catch(() => {})
      throw err
    }

    // 3) Se o Asaas estiver ligado, envia o PIX automático; senão fica PENDING na
    //    fila manual (admin paga e marca). Falha no envio → ESTORNA a carteira.
    if (this.asaas.enabled) {
      try {
        const transfer = await this.asaas.createPixTransfer({
          value: Number(amount),
          pixAddressKey: courier.pixKey,
          pixAddressKeyType: courier.pixKeyType,
          externalReference: withdrawal.id,
          description: `Repasse Tá Barato — entregador ${courier.id.slice(0, 8)}`,
        })
        await this.prisma.withdrawal.update({
          where: { id: withdrawal.id },
          data: { status: 'PROCESSING', asaasTransferId: transfer.id },
        })
        return { message: 'Saque solicitado! O PIX está sendo processado e cai em instantes.' }
      } catch (err: any) {
        // Estorna: o PIX não saiu, o dinheiro volta pra carteira.
        await this.wallet.credit(courier.id, 'COURIER', amount, 'Estorno de saque não concluído', `estorno-${ref}`)
        await this.prisma.withdrawal.update({
          where: { id: withdrawal.id },
          data: { status: 'FAILED', failReason: String(err?.message ?? err).slice(0, 300) },
        })
        this.logger.error(`Saque ${withdrawal.id} falhou no Asaas — carteira estornada`, err)
        throw new BadRequestException('Não foi possível enviar o PIX agora. Seu saldo foi mantido. Tente novamente em instantes.')
      }
    }

    return { message: 'Saque solicitado! O valor será enviado via PIX para a chave cadastrada.' }
  }

  /**
   * Autorização automática de saque (Asaas "Mecanismo de segurança" / validação de
   * saque por webhook): o Asaas chama isto ~5s após a transferência ser criada e
   * respondemos APPROVED — dispensa o token SMS manual. A conta é dedicada a
   * repasses do Tá Barato e o webhook já é protegido por token, então aprovamos;
   * se houver externalReference, confirmamos que casa com um saque nosso.
   */
  async authorizeAsaasTransfer(body: any): Promise<{ status: 'APPROVED' | 'REFUSED'; refuseReason?: string }> {
    const ref = body?.transfer?.externalReference ?? body?.externalReference ?? body?.payment?.externalReference
    // SEGURANÇA: só auto-aprova uma transferência que casa com um saque NOSSO ainda em
    // andamento. Sem ref ou sem saque casado → REFUSED (nunca aprovar no escuro).
    if (!ref) {
      this.logger.warn('Asaas authorize: operação sem referência — REFUSED')
      return { status: 'REFUSED', refuseReason: 'Operação sem referência.' }
    }
    try {
      const w = await this.prisma.withdrawal.findUnique({ where: { id: String(ref) } })
      if (w && (w.status === 'PENDING' || w.status === 'PROCESSING')) {
        const t = body?.transfer ?? {}
        // Valor tem que ser o do saque (o Asaas recomenda conferir valor e destino).
        if (t.value != null && Math.abs(Number(t.value) - Number(w.amount)) > 0.009) {
          this.logger.warn(`Asaas authorize: valor ${t.value} ≠ saque ${w.amount} (ref ${ref}) — REFUSED`)
          return { status: 'REFUSED', refuseReason: 'Valor diferente do saque solicitado.' }
        }
        // BaaS: o saque da loja só vai para conta do PRÓPRIO lojista (CNPJ da loja ou
        // CPF do dono). O Asaas resolve a chave PIX e manda o documento do destino.
        if (w.ownerType === 'STORE' && w.ownerId) {
          const destino = soDigitos(t.bankAccount?.cpfCnpj)
          if (destino) {
            const permitidos = await this.documentosDaLoja(w.ownerId)
            if (permitidos.length && !permitidos.includes(destino)) {
              this.logger.warn(`Asaas authorize: destino não é do lojista (saque ${ref}) — REFUSED`)
              return { status: 'REFUSED', refuseReason: 'A chave PIX não é do titular da loja.' }
            }
          }
        }
        return { status: 'APPROVED' }
      }
    } catch (err) {
      this.logger.error('Asaas authorize: erro ao validar saque', err as any)
    }
    this.logger.warn(`Asaas authorize: sem saque casado p/ ref ${ref} — REFUSED`)
    return { status: 'REFUSED', refuseReason: 'Operação não reconhecida.' }
  }

  /** CNPJ/CPF da loja + CPF do dono, só dígitos — os titulares aceitos no saque da loja. */
  private async documentosDaLoja(storeId: string): Promise<string[]> {
    const store = await this.prisma.store.findUnique({
      where: { id: storeId },
      select: { cnpj: true, user: { select: { cpf: true } } },
    })
    return [soDigitos(store?.cnpj), soDigitos(store?.user?.cpf)].filter((d): d is string => !!d)
  }

  /**
   * Webhook do Asaas (status da transferência). Marca o saque DONE ou, na falha,
   * FAILED + estorna a carteira. Idempotente: a transição só acontece uma vez
   * (updateMany com guarda de status).
   */
  async handleAsaasTransferWebhook(event: string, transfer: { id?: string; externalReference?: string; failReason?: string }) {
    const withdrawal = transfer.externalReference
      ? await this.prisma.withdrawal.findUnique({ where: { id: transfer.externalReference } })
      : transfer.id
        ? await this.prisma.withdrawal.findFirst({ where: { asaasTransferId: transfer.id } })
        : null
    if (!withdrawal) return

    if (event === 'TRANSFER_DONE') {
      await this.prisma.withdrawal.updateMany({
        where: { id: withdrawal.id, status: 'PROCESSING' },
        data: { status: 'DONE' },
      })
      return
    }

    if (event === 'TRANSFER_FAILED' || event === 'TRANSFER_CANCELLED' || event === 'TRANSFER_BLOCKED') {
      // SEGURANÇA: re-consulta o status REAL da transferência no Asaas antes de estornar.
      // O corpo do webhook pode ser forjado; estornar um saque que NA VERDADE saiu =
      // dinheiro em dobro. Só estorna se o Asaas confirmar que não foi concluído.
      if (this.asaas.enabled && withdrawal.asaasTransferId) {
        try {
          const t = await this.asaas.getTransfer(withdrawal.asaasTransferId)
          const inProgressOrDone = ['DONE', 'PENDING', 'BANK_PROCESSING'].includes(t.status)
          if (inProgressOrDone) {
            this.logger.warn(`Transfer webhook ${event} p/ saque ${withdrawal.id}, mas status real=${t.status} — NÃO estorna`)
            return
          }
        } catch (err) {
          this.logger.warn(`Falha ao re-consultar transferência ${withdrawal.asaasTransferId} — NÃO estorna por segurança`)
          return
        }
      }
      // Estorna só uma vez: a transição PROCESSING→FAILED serve de guarda de idempotência.
      const res = await this.prisma.withdrawal.updateMany({
        where: { id: withdrawal.id, status: 'PROCESSING' },
        data: { status: 'FAILED', failReason: (transfer.failReason ?? event).slice(0, 300) },
      })
      if (res.count > 0) {
        // Estorno genérico (loja ou entregador). Fallback pro courierId nos saques
        // legados (criados antes de owner_type/owner_id existirem).
        const ownerId = withdrawal.ownerId ?? withdrawal.courierId
        const ownerType = (withdrawal.ownerType ?? 'COURIER') as 'STORE' | 'COURIER'
        if (ownerId) {
          await this.wallet.credit(ownerId, ownerType, Number(withdrawal.amount),
            'Estorno de saque não concluído', `estorno-saque-${withdrawal.id}`)
        }
      }
    }
  }

  // Quanto tempo um saque pode ficar PROCESSING antes de a gente desconfiar do webhook.
  private static readonly STUCK_TRANSFER_MIN = 10

  /**
   * Reconciliação de saques travados.
   *
   * O desfecho de um saque (DONE/FAILED) chega pelo WEBHOOK do Asaas. Se o webhook
   * falha — token trocado, instabilidade, URL errada — o saque fica PROCESSING pra
   * sempre: dinheiro debitado da carteira, nunca confirmado, e ninguém percebe.
   * Aqui a gente pergunta ao Asaas qual é o status real e fecha o caso.
   *
   * Usa o MESMO claim atômico do webhook (updateMany where status PROCESSING), então
   * webhook e cron podem correr juntos sem estornar duas vezes: quem chegar primeiro
   * muda o status, o segundo pega count=0 e não credita nada.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async reconcileStuckTransfers() {
    if (!this.asaas.enabled) return

    const cutoff = new Date(Date.now() - CouriersService.STUCK_TRANSFER_MIN * 60_000)
    const stuck = await this.prisma.withdrawal.findMany({
      where: { status: 'PROCESSING', asaasTransferId: { not: null }, createdAt: { lt: cutoff } },
      take: 50,
    })

    // Saques que nunca chegaram a ser enviados (criados com o Asaas desligado):
    // não dá pra resolver sozinho, mas tem que aparecer no log — é dinheiro parado.
    const orphanPending = await this.prisma.withdrawal.count({
      where: { status: 'PENDING', createdAt: { lt: cutoff } },
    })
    if (orphanPending > 0) {
      this.logger.warn(`[Saques] ${orphanPending} saque(s) PENDING nunca enviados — saldo já debitado, precisa de ação manual.`)
    }

    if (stuck.length === 0) return
    this.logger.log(`[Saques] Reconciliando ${stuck.length} saque(s) em PROCESSING há mais de ${CouriersService.STUCK_TRANSFER_MIN}min`)

    for (const w of stuck) {
      try {
        const t = await this.asaas.getTransfer(w.asaasTransferId!)

        if (t.status === 'DONE') {
          await this.prisma.withdrawal.updateMany({
            where: { id: w.id, status: 'PROCESSING' },
            data: { status: 'DONE' },
          })
          this.logger.log(`[Saques] ${w.id.slice(0, 8)} confirmado como DONE pela reconciliação`)
          continue
        }

        // Ainda em trânsito no banco: não é travamento, é só demora.
        if (['PENDING', 'BANK_PROCESSING'].includes(t.status)) continue

        // Qualquer outro status = não saiu. Fecha como FAILED e devolve o saldo.
        const res = await this.prisma.withdrawal.updateMany({
          where: { id: w.id, status: 'PROCESSING' },
          data: { status: 'FAILED', failReason: `Reconciliação: Asaas retornou ${t.status}`.slice(0, 300) },
        })
        if (res.count > 0) {
          const ownerId = w.ownerId ?? w.courierId
          const ownerType = (w.ownerType ?? 'COURIER') as 'STORE' | 'COURIER'
          if (ownerId) {
            await this.wallet.credit(ownerId, ownerType, Number(w.amount),
              'Estorno de saque não concluído', `estorno-saque-${w.id}`)
          }
          this.logger.warn(`[Saques] ${w.id.slice(0, 8)} falhou (${t.status}) — carteira estornada pela reconciliação`)
        }
      } catch (err) {
        // Não conseguiu falar com o Asaas: deixa para a próxima rodada. Nunca
        // estorna no escuro — isso é o que evita pagar duas vezes.
        this.logger.warn(`[Saques] Falha ao reconciliar ${w.id.slice(0, 8)} — tentando de novo depois`)
      }
    }
  }

  /** Cadastra/atualiza a chave PIX do entregador (pra receber os saques). */
  async updatePixKey(userId: string, pixKey: string, pixKeyType?: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier not found')
    const key = (pixKey ?? '').trim()
    if (!key) throw new BadRequestException('Informe uma chave PIX válida.')
    if (key.length > 140) throw new BadRequestException('Chave PIX inválida.')
    await this.prisma.courier.update({
      where: { id: courier.id },
      data: { pixKey: key, ...(pixKeyType ? { pixKeyType } : {}) },
    })
    return { pixKey: key, pixKeyType: pixKeyType ?? courier.pixKeyType }
  }

  async returnDelivery(userId: string, deliveryId: string) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier not found')

    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, courierId: courier.id },
    })
    if (!delivery) throw new NotFoundException('Delivery not found')

    const returnable: DeliveryStatus[] = ['COURIER_HEADING_TO_STORE', 'COURIER_AT_STORE']
    if (!returnable.includes(delivery.status)) {
      throw new BadRequestException('Não é possível devolver após coletar o pedido.')
    }

    // Devolução ATÔMICA: só libera se o status AINDA for devolvível e ainda for deste
    // entregador. Sem isso, um "avançar" concorrente (ex.: COURIER_AT_STORE → PICKED_UP)
    // entre a leitura e a escrita era sobrescrito, reabrindo pra matching um pedido
    // que o entregador já tinha coletado.
    const claim = await this.prisma.delivery.updateMany({
      where: { id: deliveryId, courierId: courier.id, status: { in: returnable } },
      data: { courierId: null, status: 'SEARCHING_COURIER' },
    })
    if (claim.count === 0) {
      throw new ConflictException('Não foi possível devolver: o status da entrega mudou.')
    }

    // Tira o entregador que devolveu da sala do pedido — senão ele continuaria
    // recebendo o GPS/chat do PRÓXIMO entregador (vazamento de localização).
    await this.gateway?.evictUserFromOrder(delivery.orderId, userId)

    // Reinicia a busca por entregador — antes a entrega devolvida ficava "silenciosa"
    // (nenhum push a outros entregadores) até reiniciar o servidor.
    const order = await this.prisma.order.findUnique({
      where: { id: delivery.orderId },
      select: { store: { select: { lat: true, lng: true } } },
    })
    if (order?.store) {
      this.matching?.startMatching(deliveryId, order.store.lat, order.store.lng)
        .catch((err) => this.logger.warn('Re-match after return failed', err))
    }

    return this.prisma.delivery.findUnique({ where: { id: deliveryId } })
  }

  async advanceDelivery(userId: string, deliveryId: string, photoUrl?: string, code?: string, lat?: number, lng?: number) {
    const courier = await this.prisma.courier.findUnique({ where: { userId } })
    if (!courier) throw new NotFoundException('Courier not found')

    const delivery = await this.prisma.delivery.findFirst({
      where: { id: deliveryId, courierId: courier.id },
      include: {
        order: {
          include: {
            user: { select: { id: true, pushToken: true } },
            store: { include: { user: { select: { id: true, pushToken: true } } } },
            address: { select: { lat: true, lng: true } },
          },
        },
      },
    })
    if (!delivery) throw new NotFoundException('Delivery not found')

    const transitions: Partial<Record<DeliveryStatus, DeliveryStatus>> = {
      COURIER_ASSIGNED: 'COURIER_HEADING_TO_STORE', // atribuição manual pela loja
      COURIER_HEADING_TO_STORE: 'COURIER_AT_STORE',
      COURIER_AT_STORE: 'PICKED_UP',
      PICKED_UP: 'HEADING_TO_CLIENT', // "Saí para entrega" — passo explícito antes de entregar
      HEADING_TO_CLIENT: 'DELIVERED',
    }

    const nextStatus = transitions[delivery.status]
    if (!nextStatus) throw new BadRequestException('Cannot advance from current delivery status')

    // ANTI-FRAUDE: para finalizar (→ DELIVERED) o entregador precisa informar o
    // código de 6 dígitos que o CLIENTE vê no app. Sem o código correto, não
    // finaliza e não recebe. Impede "marcar entregue" sem entregar de fato.
    if (nextStatus === 'DELIVERED') {
      const expected = (delivery as any).order?.deliveryCode as string | null | undefined
      // Só exige código quando o pedido tem um (pedidos antigos sem código ficam liberados).
      if (expected) {
        const provided = (code ?? '').trim()
        if (!provided) throw new BadRequestException('Informe o código de entrega do cliente.')
        if (provided !== expected) {
          // Consome UMA tentativa de forma ATÔMICA e limitada: o UPDATE só ocorre se
          // ainda houver tentativas (< 5). Assim N requisições concorrentes com códigos
          // diferentes não furam o limite — antes o gate lia um contador do snapshot
          // velho e o brute-force paralelo passava batido.
          const bumped = await this.prisma.order.updateMany({
            where: { id: delivery.orderId, deliveryCodeAttempts: { lt: 5 } },
            data: { deliveryCodeAttempts: { increment: 1 } },
          })
          if (bumped.count === 0) {
            throw new BadRequestException('Muitas tentativas de código incorreto. Contate o suporte para concluir a entrega.')
          }
          const fresh = await this.prisma.order.findUnique({
            where: { id: delivery.orderId }, select: { deliveryCodeAttempts: true },
          })
          const left = Math.max(0, 5 - (fresh?.deliveryCodeAttempts ?? 5))
          throw new BadRequestException(`Código de entrega incorreto.${left > 0 ? ` ${left} tentativa(s) restante(s).` : ''}`)
        }
        // Código correto, mas bloqueia mesmo assim se o pedido já estourou o limite
        // (lockout anti-brute-force) — re-lê o contador atômico, não o snapshot.
        const fresh = await this.prisma.order.findUnique({
          where: { id: delivery.orderId }, select: { deliveryCodeAttempts: true },
        })
        if ((fresh?.deliveryCodeAttempts ?? 0) >= 5) {
          throw new BadRequestException('Muitas tentativas de código incorreto. Contate o suporte para concluir a entrega.')
        }
      }

      // ANTI-FRAUDE (cerca geográfica): o entregador precisa estar fisicamente
      // próximo ao endereço do cliente para finalizar. Impede marcar "entregue"
      // longe do local. Só aplica se houver coords do endereço e a cerca estiver ativa.
      const radius = this.geofenceMeters
      const addr = (delivery as any).order?.address as { lat: number | null; lng: number | null } | undefined
      if (radius > 0 && addr?.lat != null && addr?.lng != null) {
        if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng)) {
          throw new BadRequestException('Ative a localização para confirmar a entrega no endereço do cliente.')
        }
        const dist = distanceMeters(lat, lng, Number(addr.lat), Number(addr.lng))
        if (dist > radius) {
          throw new BadRequestException(
            `Você está a ${Math.round(dist)}m do endereço. Aproxime-se do cliente para confirmar a entrega.`,
          )
        }
      }
    }

    const updateData: Record<string, any> = { status: nextStatus }
    if (nextStatus === 'PICKED_UP') updateData.pickedUpAt = new Date()
    if (nextStatus === 'DELIVERED') {
      updateData.deliveredAt = new Date()
      if (photoUrl) updateData.photoUrl = photoUrl
    }

    const fromStatus = delivery.status
    let updated: any = null

    if (nextStatus === 'DELIVERED') {
      const fullOrder = await this.prisma.order.findUnique({
        where: { id: delivery.orderId },
        select: {
          subtotal: true, couponDiscount: true, promoDiscount: true, storeId: true, paidViaSplit: true,
          freeShipping: true, deliveryFee: true, installmentInterest: true, paymentFee: true,
          payment: { select: { status: true } },
        },
      })
      if (!fullOrder) throw new NotFoundException('Order not found')

      // Só movimenta dinheiro se o pedido foi realmente pago.
      const isPaid = fullOrder.payment?.status === 'PAID'
      const courierFee = Number(delivery.courierFee)
      const platformCommission = await this.settings.commissionFor(Number(fullOrder.subtotal))
      // Cupom de frete grátis: a LOJA absorve a entrega → desconta do repasse dela
      // (o entregador continua recebendo a taxa normalmente, paga pela plataforma).
      const storeDeliveryAbsorbed = fullOrder.freeShipping ? Number(fullOrder.deliveryFee) : 0
      // Loja recebe: subtotal − cupom − promoção − comissão − (frete, se frete grátis)
      // − taxa do pagamento + juros do parcelado. Absorve o CUPOM e a PROMOÇÃO
      // "Leve X Pague Y" (ofertas dela), mas NÃO a fidelidade (bancada pela plataforma).
      const pagamento = Number(fullOrder.installmentInterest ?? 0) - Number(fullOrder.paymentFee ?? 0)
      const storeAmount = Math.max(0, Math.round((Number(fullOrder.subtotal) - Number(fullOrder.couponDiscount) - Number((fullOrder as any).promoDiscount ?? 0) - platformCommission - storeDeliveryAbsorbed + pagamento) * 100) / 100)
      // Fonte da verdade: a flag gravada no pedido no momento da cobrança (não o
      // mpConnected atual, que pode ter mudado após o split → evita pagar a loja 2x).
      const storePaidViaSplit = fullOrder.paidViaSplit

      // Repasse ao entregador via MP (externo; atualmente no-op/flag-guarded, cai na
      // carteira). DEVE ser idempotente por orderId quando o endpoint 1:N do MP entrar,
      // pois roda antes do commit da transação abaixo.
      const courierPaidViaMp = isPaid
        ? (await this.mpOauth.payoutCourier(courier as any, courierFee, delivery.orderId)).done
        : false

      // H5: claim + status DELIVERED + créditos num ÚNICO $transaction. Se qualquer
      // parte falhar, NADA é commitado (o status não vira DELIVERED) → o retry
      // reprocessa limpo, sem perder o crédito da loja/entregador.
      await this.prisma.$transaction(async (tx) => {
        // CLAIM ATÔMICO dentro da transação: só UM chamador move fromStatus -> DELIVERED
        // (barra double-credit por duplo-tap/retry concorrente).
        const claim = await tx.delivery.updateMany({
          where: { id: deliveryId, status: fromStatus },
          data: updateData,
        })
        if (claim.count === 0) throw new ConflictException('Entrega já foi atualizada.')

        await tx.order.update({ where: { id: delivery.orderId }, data: { status: 'DELIVERED' } })
        if (!isPaid) return // pedido não pago: não credita ninguém

        if (!courierPaidViaMp) {
          const courierWallet = await tx.wallet.upsert({
            where: { ownerId_ownerType: { ownerId: courier.id, ownerType: 'COURIER' } },
            update: {}, create: { ownerId: courier.id, ownerType: 'COURIER', balance: 0 },
          })
          await tx.wallet.update({ where: { id: courierWallet.id }, data: { balance: { increment: courierFee } } })
          await tx.transaction.create({
            data: { walletId: courierWallet.id, amount: courierFee, type: 'CREDIT',
              description: `Entrega #${delivery.orderId.slice(0, 8)}`, referenceId: delivery.id },
          })
        }

        if (!storePaidViaSplit && storeAmount > 0) {
          const storeWallet = await tx.wallet.upsert({
            where: { ownerId_ownerType: { ownerId: fullOrder.storeId, ownerType: 'STORE' } },
            update: {}, create: { ownerId: fullOrder.storeId, ownerType: 'STORE', balance: 0 },
          })
          await tx.wallet.update({ where: { id: storeWallet.id }, data: { balance: { increment: storeAmount } } })
          await tx.transaction.create({
            data: { walletId: storeWallet.id, amount: storeAmount, type: 'CREDIT',
              description: `Pedido #${delivery.orderId.slice(0, 8)}`, referenceId: delivery.orderId },
          })
        }
      })

      updated = await this.prisma.delivery.findUnique({ where: { id: deliveryId } })

      // Pontos de fidelidade ao consumidor (só se pago; fire-and-forget)
      if (isPaid) {
        const ord = await this.prisma.order.findUnique({ where: { id: delivery.orderId }, select: { userId: true } })
        if (ord) {
          this.loyalty.earnPoints(ord.userId, delivery.orderId, Number(fullOrder.subtotal)).catch(() => {})
          // Bônus de indicação: só no 1º pedido ENTREGUE do indicado (anti-farming).
          this.grantReferralIfFirstOrder(ord.userId).catch(() => {})
        }
      }
    } else {
      // Transição não-terminal — claim atômico também (evita avanço concorrente)
      const claim = await this.prisma.delivery.updateMany({
        where: { id: deliveryId, status: fromStatus },
        data: updateData,
      })
      if (claim.count === 0) throw new ConflictException('Entrega já foi atualizada.')
      updated = await this.prisma.delivery.findUnique({ where: { id: deliveryId } })
    }

    const pushMessages: Partial<Record<DeliveryStatus, { title: string; body: string }>> = {
      COURIER_AT_STORE:  { title: '📍 Entregador na loja', body: 'O entregador chegou à loja e está coletando seu pedido.' },
      PICKED_UP:         { title: '📦 Pedido coletado',    body: 'O entregador pegou seu pedido e já vai sair para entrega.' },
      HEADING_TO_CLIENT: { title: '🚴 Pedido a caminho!',  body: 'O entregador saiu para entrega e está vindo até você. Fique de olho!' },
      DELIVERED:         { title: '🎉 Pedido entregue!',   body: 'Aproveite! Avalie sua compra — dá pra anexar foto — e o entregador.' },
    }
    const msg = pushMessages[nextStatus]
    const pushToken = delivery.order.user?.pushToken
    if (msg && pushToken) {
      this.push.send(pushToken, msg.title, msg.body, { orderId: delivery.orderId })
    }
    if (msg) {
      // Entregue → a notificação abre a página do pedido já na seção de avaliação.
      const notifData: Record<string, unknown> = { orderId: delivery.orderId }
      if (nextStatus === 'DELIVERED') notifData.focus = 'avaliar'
      this.notifications.create(delivery.order.user.id, 'DELIVERY_UPDATE', msg.title, msg.body, notifData).catch((err) => {
        this.logger.warn('Failed to create delivery notification', err)
      })
    }

    // Notify store owner when courier picks up the order
    if (nextStatus === 'PICKED_UP') {
      const storeUser = (delivery.order as any).store?.user
      if (storeUser?.pushToken) {
        this.push.send(
          storeUser.pushToken,
          '🛵 Pedido coletado!',
          `Entregador ${courier.id.slice(0, 8)} coletou o pedido #${delivery.orderId.slice(-6).toUpperCase()}.`,
          { orderId: delivery.orderId },
        )
      }
      if (storeUser?.id) {
        this.notifications.create(storeUser.id, 'DELIVERY_UPDATE',
          '🛵 Pedido coletado!',
          `O entregador saiu com o pedido #${delivery.orderId.slice(-6).toUpperCase()}.`,
          { orderId: delivery.orderId },
        ).catch(() => {})
      }
    }

    return updated
  }

  /**
   * Bônus de indicação: pago só quando o INDICADO conclui o 1º pedido (entregue+pago).
   * Mata o farming de contas descartáveis que nunca compram. Claim atômico garante
   * uma única concessão por indicado, mesmo com entregas concorrentes.
   */
  private async grantReferralIfFirstOrder(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { referredBy: true, referralRewarded: true },
    })
    if (!user?.referredBy || user.referralRewarded) return
    const claim = await this.prisma.user.updateMany({
      where: { id: userId, referralRewarded: false, referredBy: { not: null } },
      data: { referralRewarded: true },
    })
    if (claim.count === 0) return // outro processo já concedeu
    await this.loyalty.grantReferralBonus(user.referredBy, userId).catch(() => {})
  }
}
