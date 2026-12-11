import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { AsaasAccountStatus, AsaasService } from '../payments/asaas.service'
import { CryptoService } from '../common/crypto.service'
import { PushService } from '../common/push.service'
import { NotificationsService } from '../notifications/notifications.service'

/** Confere de tempos em tempos as subcontas ainda não aprovadas. */
const INTERVALO_MS = 30 * 60_000

/** Tipos de documento que o Asaas aceita no envio por API (o resto vai pelo link). */
const TIPOS_ACEITOS = new Set([
  'ALLOW_BANK_ACCOUNT_DEPOSIT_STATEMENT', 'CUSTOM', 'EMANCIPATION_OF_MINORS', 'ENTREPRENEUR_REQUIREMENT',
  'IDENTIFICATION_SELFIE', 'IDENTIFICATION', 'INVOICE', 'MEI_CERTIFICATE', 'MINUTES_OF_CONSTITUTION',
  'MINUTES_OF_ELECTION', 'POWER_OF_ATTORNEY', 'SOCIAL_CONTRACT',
])

/** Login do Asaas: subconta comum (não BaaS) envia RG e selfie por lá, não pela API. */
export const ASAAS_LOGIN_URL = 'https://www.asaas.com/login/auth'

/**
 * E-mail com que a subconta da loja é criada no Asaas. O Asaas exige e-mail único por
 * subconta, então usamos o alias +loja<id> (cai na mesma caixa do lojista).
 */
export function emailDaSubconta(baseEmail: string, storeId: string): string {
  const [local, domain] = baseEmail.split('@')
  return domain ? `${local}+loja${storeId.slice(0, 8)}@${domain}` : baseEmail
}

/**
 * O Asaas só aceita por API documentos de subconta BaaS (white label). Na subconta comum,
 * RG e selfie são enviados pelo titular no app/site do Asaas — o grupo vem sem
 * onboardingUrl, mas a descrição avisa ("acesse nosso aplicativo...") e o upload é recusado.
 */
function soPeloAsaas(g: { type: string; description: string | null; onboardingUrl: string | null }): boolean {
  if (g.onboardingUrl) return false
  if (g.type === 'IDENTIFICATION' || g.type === 'IDENTIFICATION_SELFIE') return true
  return /aplicativo|link de onboarding/i.test(g.description ?? '')
}

/**
 * Verificação da subconta Asaas da loja (o "KYC" do split).
 *
 * Criar a subconta não basta: o Asaas só aceita repasse (split) para ela depois que
 * os documentos do titular são aprovados. O lojista vê aqui o que falta e envia pelo
 * app — arquivo comum passa pela nossa API direto pro Asaas (não guardamos), e o que
 * o Asaas exige pelo link dele (selfie/prova de vida) abre a página do Asaas.
 */
@Injectable()
export class AsaasVerificationService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AsaasVerificationService.name)
  private timer?: NodeJS.Timeout

  constructor(
    private prisma: PrismaService,
    private asaas: AsaasService,
    private crypto: CryptoService,
    private push: PushService,
    private notifications: NotificationsService,
  ) {}

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return
    // Nunca deixa a rotina derrubar a API (ex.: coluna faltando no banco).
    const rodar = () => {
      this.conferirPendentes().catch((err) =>
        this.logger.error(`Conferência das subcontas falhou: ${err?.message ?? err}`),
      )
    }
    this.timer = setInterval(rodar, INTERVALO_MS)
    this.timer.unref?.()
    setTimeout(rodar, 60_000).unref?.()
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer)
  }

  /** Lojas com subconta ainda não aprovada: atualiza a situação (e avisa quem foi aprovado). */
  async conferirPendentes() {
    if (!this.asaas.enabled) return
    const lojas = await this.prisma.store.findMany({
      where: {
        asaasApiKey: { not: null },
        OR: [{ asaasAccountStatus: null }, { asaasAccountStatus: { not: 'APPROVED' } }],
      },
      select: { id: true },
      take: 50,
    })
    for (const l of lojas) {
      await this.atualizarSituacao(l.id).catch((err) =>
        this.logger.warn(`Situação da subconta da loja ${l.id.slice(0, 8)} não atualizada: ${err?.message ?? err}`),
      )
    }
  }

  /** Consulta o Asaas e grava a situação geral. Avisa o lojista quando vira APPROVED. */
  async atualizarSituacao(storeId: string): Promise<AsaasAccountStatus | null> {
    const store = await this.prisma.store.findUnique({
      where: { id: storeId },
      select: { id: true, userId: true, asaasApiKey: true, asaasAccountStatus: true },
    })
    const key = store?.asaasApiKey ? this.crypto.decrypt(store.asaasApiKey) : null
    if (!store || !key) return null

    const status = await this.asaas.getAccountStatus(key)
    const antes = store.asaasAccountStatus
    await this.prisma.store.update({
      where: { id: store.id },
      data: { asaasAccountStatus: status.general, asaasStatusCheckedAt: new Date() },
    })

    if (status.general !== antes && (status.general === 'APPROVED' || status.general === 'REJECTED')) {
      this.logger.log(`Subconta da loja ${store.id.slice(0, 8)}: ${antes ?? '—'} → ${status.general}`)
      await this.avisar(store.userId, status.general)
    }
    return status
  }

  private async avisar(userId: string, general: string) {
    const aprovada = general === 'APPROVED'
    const titulo = aprovada ? 'Conta de recebimento aprovada' : 'Conta de recebimento recusada'
    const texto = aprovada
      ? 'Pronto! Sua loja já pode receber pedidos, e sua parte de cada venda cai direto na sua conta.'
      : 'O Asaas recusou algum dado ou documento. Abra Configurações da loja para ver o que corrigir.'
    const data = { screen: 'store-settings' }
    this.notifications.create(userId, 'PAYMENT', titulo, texto, data).catch(() => {})
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { pushToken: true } })
    if (user?.pushToken) this.push.send(user.pushToken, titulo, texto, data).catch(() => {})
  }

  private async lojaComChave(userId: string) {
    const store = await this.prisma.store.findUnique({
      where: { userId },
      select: { id: true, asaasApiKey: true, asaasWalletId: true, user: { select: { email: true } } },
    })
    if (!store) throw new NotFoundException('Store not found')
    const key = store.asaasApiKey ? this.crypto.decrypt(store.asaasApiKey) : null
    if (!store.asaasWalletId || !key) {
      throw new BadRequestException('Configure os recebimentos antes de enviar os documentos.')
    }
    return { store, key }
  }

  /** O que o lojista vê: situação da conta + documentos pedidos pelo Asaas. */
  async verificacao(userId: string) {
    const { store, key } = await this.lojaComChave(userId)
    const status = await this.atualizarSituacao(store.id).catch((err) => {
      this.logger.warn(`Situação da subconta da loja ${store.id.slice(0, 8)}: ${err?.message ?? err}`)
      return null
    })

    let documentos: Awaited<ReturnType<AsaasService['getAccountDocuments']>> | null = null
    let documentosIndisponiveis = false
    try {
      documentos = await this.asaas.getAccountDocuments(key)
    } catch (err: any) {
      // Subconta que não é white label: o Asaas não libera a lista por API — o titular
      // conclui pelo e-mail que o Asaas manda.
      documentosIndisponiveis = true
      this.logger.warn(`Documentos da subconta da loja ${store.id.slice(0, 8)}: ${err?.message ?? err}`)
    }

    return {
      status,
      approved: status?.general === 'APPROVED',
      rejectReasons: documentos?.rejectReasons ?? null,
      documentosIndisponiveis,
      documents: (documentos?.groups ?? [])
        .filter((g) => g.status !== 'IGNORED')
        .map((g) => {
          if (soPeloAsaas(g)) {
            // O app/web já abrem `onboardingUrl` no botão "Fazer verificação": aponta pro
            // login do Asaas e explica com qual e-mail entrar.
            const email = store.user?.email ? emailDaSubconta(store.user.email, store.id) : null
            return {
              ...g,
              onboardingUrl: ASAAS_LOGIN_URL,
              description:
                'O Asaas pede este documento no app ou no site dele. Toque em "Fazer verificação" e entre com o e-mail ' +
                (email ? `${email} ` : 'da sua conta de recebimento ') +
                '(com o "+loja..." mesmo). Ainda não tem senha? Toque em "Esqueci minha senha" e crie uma pelo e-mail que vai chegar.',
              canUpload: false,
            }
          }
          // Com link: só pelo Asaas. Sem link: envio de arquivo pelo app.
          return { ...g, canUpload: !g.onboardingUrl && TIPOS_ACEITOS.has(g.type) && g.status !== 'APPROVED' }
        }),
    }
  }

  /** Repassa o arquivo ao Asaas. Não guarda o documento em lugar nenhum. */
  async enviarDocumento(userId: string, groupId: string, file?: Express.Multer.File) {
    if (!file) throw new BadRequestException('Escolha o arquivo do documento.')
    const { key } = await this.lojaComChave(userId)

    const { groups } = await this.asaas.getAccountDocuments(key)
    const grupo = groups.find((g) => g.id === groupId)
    if (!grupo) throw new NotFoundException('Esse documento não está mais pendente. Atualize a tela.')
    if (soPeloAsaas(grupo)) {
      throw new BadRequestException('O Asaas pede este documento no app ou no site dele. Atualize a tela e toque em "Fazer verificação".')
    }
    if (grupo.onboardingUrl) {
      throw new BadRequestException('Este documento é enviado pela página de verificação do Asaas. Toque em "Fazer verificação".')
    }

    try {
      const r = await this.asaas.uploadAccountDocument(
        key,
        grupo.id,
        { buffer: file.buffer, filename: file.originalname || 'documento', mimetype: file.mimetype },
        grupo.type,
      )
      return { status: r.status }
    } catch (err: any) {
      throw new BadRequestException(`O Asaas não aceitou o arquivo: ${String(err?.message ?? 'tente outro arquivo').slice(0, 200)}`)
    }
  }
}
