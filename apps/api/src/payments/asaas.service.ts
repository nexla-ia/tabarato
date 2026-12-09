import { Injectable, Logger } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import * as crypto from 'crypto'

export interface AsaasTransferResult {
  id: string
  status: string
  authorized: boolean
}

/**
 * Integração com o Asaas para PIX-out (repasse automático ao entregador). Fica
 * DESLIGADA até `ASAAS_API_KEY` existir — sem a key, o saque cai na fila manual.
 *
 * Env:
 *  - ASAAS_API_KEY       chave da API (sandbox começa com $aact_hmlg_, prod $aact_prod_)
 *  - ASAAS_BASE_URL      default sandbox (https://api-sandbox.asaas.com/v3);
 *                        produção = https://api.asaas.com/v3
 *  - ASAAS_WEBHOOK_TOKEN token que o Asaas envia no header p/ validar o webhook
 */
@Injectable()
export class AsaasService {
  private readonly logger = new Logger(AsaasService.name)
  constructor(private config: ConfigService) {}

  /** Só envia PIX automático quando a key está configurada. */
  get enabled(): boolean {
    return Boolean(this.config.get<string>('ASAAS_API_KEY'))
  }

  /** Entrada de dinheiro via Asaas (PIX) — liga só quando a key existe E a flag está ligada. */
  get pixInEnabled(): boolean {
    return this.enabled && this.config.get<string>('ASAAS_PIX_ENABLED') === 'true'
  }

  /** Entrada de dinheiro via Asaas (cartão) — liga só quando a key existe E a flag está ligada. */
  get cardInEnabled(): boolean {
    return this.enabled && this.config.get<string>('ASAAS_CARD_ENABLED') === 'true'
  }

  /** Entrada de dinheiro pelo Asaas ativa (PIX ou cartão). Quando true, o modelo é
   *  CENTRALIZADO (sem split/marketplace do MP; repasse à loja via carteira + saque PIX). */
  get moneyInEnabled(): boolean {
    return this.pixInEnabled || this.cardInEnabled
  }

  private avisouAmbiente = false

  /**
   * Endereço da API. O ambiente sai da PRÓPRIA chave ($aact_prod_ = produção,
   * $aact_hmlg_ = sandbox): chave de um ambiente no endereço do outro dá
   * "A chave de API informada não pertence a este ambiente" — aconteceu em
   * 13/11/2026 com a chave de produção e o ASAAS_BASE_URL sem configurar.
   * ASAAS_BASE_URL só vale quando a chave não diz o ambiente.
   */
  get baseUrl(): string {
    const PROD = 'https://api.asaas.com/v3'
    const SANDBOX = 'https://api-sandbox.asaas.com/v3'
    const key = this.config.get<string>('ASAAS_API_KEY') ?? ''
    const configurada = this.config.get<string>('ASAAS_BASE_URL')?.replace(/\/$/, '')
    const daChave = key.startsWith('$aact_prod_') ? PROD : key.startsWith('$aact_hmlg_') ? SANDBOX : null
    if (!daChave) return configurada || SANDBOX
    if (configurada && configurada !== daChave && !this.avisouAmbiente) {
      this.avisouAmbiente = true
      this.logger.warn(`ASAAS_BASE_URL (${configurada}) não é do ambiente da chave; usando ${daChave}.`)
    }
    return daChave
  }

  /** Chamada genérica à API do Asaas. Lança Error com a descrição do provedor quando !ok. */
  private async api<T = any>(method: string, path: string, body?: any, subaccountKey?: string): Promise<T> {
    // subaccountKey: chamada em nome da SUBCONTA da loja (status, documentos, saldo).
    const apiKey = subaccountKey || this.config.get<string>('ASAAS_API_KEY')
    if (!apiKey) throw new Error('ASAAS_API_KEY não configurada')
    const isForm = typeof FormData !== 'undefined' && body instanceof FormData
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        // multipart: o fetch monta o Content-Type com o boundary sozinho.
        ...(isForm ? {} : { 'Content-Type': 'application/json' }),
        'User-Agent': 'TaBarato',
        access_token: apiKey,
      },
      body: body ? (isForm ? body : JSON.stringify(body)) : undefined,
    })
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok) {
      const msg = data?.errors?.[0]?.description || `Falha na API Asaas (HTTP ${res.status})`
      this.logger.error(`Asaas ${method} ${path} falhou: ${msg}`)
      const err: any = new Error(msg)
      err.asaas = data?.errors ?? data
      err.httpStatus = res.status
      throw err
    }
    return data as T
  }

  /** dueDate exigido pelo Asaas — usamos "hoje" (PIX/cartão são cobrança imediata). */
  private today(): string {
    // Vilhena/RO = UTC-4. Fixa o fuso pra não virar o dia à meia-noite UTC.
    const now = new Date(Date.now() - 4 * 60 * 60 * 1000)
    return now.toISOString().slice(0, 10)
  }

  // ── ENTRADA DE DINHEIRO (cobrança) ─────────────────────────────────────────────

  /**
   * Cria (ou reaproveita não é feito aqui — quem cacheia é o PaymentsService) um
   * cliente no Asaas. cpfCnpj é OBRIGATÓRIO pra emitir cobrança.
   */
  async createCustomer(input: {
    name: string
    cpfCnpj: string
    email?: string
    phone?: string
    externalReference?: string
  }): Promise<{ id: string }> {
    const data = await this.api<any>('POST', '/customers', {
      name: input.name,
      cpfCnpj: (input.cpfCnpj || '').replace(/\D/g, ''),
      email: input.email,
      mobilePhone: input.phone ? input.phone.replace(/\D/g, '') : undefined,
      externalReference: input.externalReference,
      notificationDisabled: true, // não deixa o Asaas mandar cobrança por e-mail/SMS ao cliente
    })
    return { id: data.id }
  }

  /** Cria uma cobrança PIX. Retorna o id da cobrança e o status inicial (PENDING). */
  async createPixCharge(input: {
    customerId: string
    value: number
    orderId: string
    description?: string
    split?: Array<{ walletId: string; fixedValue: number }> // parte de cada loja → subconta dela
  }): Promise<{ id: string; status: string }> {
    const data = await this.api<any>('POST', '/payments', {
      customer: input.customerId,
      billingType: 'PIX',
      value: Math.round(input.value * 100) / 100,
      dueDate: this.today(),
      description: input.description,
      externalReference: input.orderId,
      ...(input.split?.length ? { split: input.split } : {}),
    })
    return { id: data.id, status: data.status }
  }

  /** Busca o QR Code (imagem base64 + copia-e-cola) de uma cobrança PIX. */
  async getPixQrCode(paymentId: string): Promise<{ encodedImage: string | null; payload: string | null }> {
    const data = await this.api<any>('GET', `/payments/${paymentId}/pixQrCode`)
    return { encodedImage: data.encodedImage ?? null, payload: data.payload ?? null }
  }

  /**
   * Cria uma cobrança de cartão (autorização SÍNCRONA — os dados do cartão vão no
   * corpo; o Asaas é PCI e não guardamos o PAN). status CONFIRMED/RECEIVED = pago.
   */
  async createCardCharge(input: {
    customerId: string
    value: number
    orderId: string
    description?: string
    remoteIp?: string
    installmentCount?: number
    creditCard: { holderName: string; number: string; expiryMonth: string; expiryYear: string; ccv: string }
    creditCardHolderInfo: {
      name: string; email: string; cpfCnpj: string; postalCode: string
      addressNumber: string; addressComplement?: string; phone?: string; mobilePhone?: string
    }
  }): Promise<{ id: string; status: string }> {
    const installments = input.installmentCount && input.installmentCount > 1 ? input.installmentCount : undefined
    const value = Math.round(input.value * 100) / 100
    const holder = input.creditCardHolderInfo
    const data = await this.api<any>('POST', '/payments', {
      customer: input.customerId,
      billingType: 'CREDIT_CARD',
      dueDate: this.today(),
      description: input.description,
      externalReference: input.orderId,
      ...(installments ? { installmentCount: installments, totalValue: value } : { value }),
      creditCard: {
        holderName: input.creditCard.holderName,
        number: (input.creditCard.number || '').replace(/\D/g, ''),
        expiryMonth: input.creditCard.expiryMonth,
        expiryYear: input.creditCard.expiryYear,
        ccv: input.creditCard.ccv,
      },
      creditCardHolderInfo: {
        name: holder.name,
        email: holder.email,
        cpfCnpj: (holder.cpfCnpj || '').replace(/\D/g, ''),
        postalCode: (holder.postalCode || '').replace(/\D/g, ''),
        addressNumber: holder.addressNumber || '0',
        addressComplement: holder.addressComplement,
        phone: holder.phone ? holder.phone.replace(/\D/g, '') : undefined,
        mobilePhone: holder.mobilePhone ? holder.mobilePhone.replace(/\D/g, '') : undefined,
      },
      ...(input.remoteIp ? { remoteIp: input.remoteIp } : {}),
    })
    return { id: data.id, status: data.status }
  }

  /** Consulta o status atual de uma cobrança (poll quando o webhook se perde). */
  async getPayment(paymentId: string): Promise<{ id: string; status: string; value: number; externalReference: string | null }> {
    const data = await this.api<any>('GET', `/payments/${paymentId}`)
    return { id: data.id, status: data.status, value: Number(data.value), externalReference: data.externalReference ?? null }
  }

  /** Consulta o status REAL de uma transferência (usado pra validar o webhook de saque). */
  async getTransfer(transferId: string): Promise<{ id: string; status: string }> {
    const data = await this.api<any>('GET', `/transfers/${transferId}`)
    return { id: data.id, status: data.status }
  }

  /** Estorno TOTAL de uma cobrança paga (usado no cancelamento do pedido). */
  async refundPayment(paymentId: string): Promise<{ status: string }> {
    const data = await this.api<any>('POST', `/payments/${paymentId}/refund`, {})
    return { status: data.status }
  }

  /**
   * Cria um Checkout HOSPEDADO (página do Asaas) pra pagamento com CARTÃO. O cliente
   * digita o cartão na página do Asaas — os dados NÃO passam pelo nosso backend (PCI
   * mínimo). Retorna o link pra redirecionar/abrir. O status vem pelo webhook
   * CHECKOUT_PAID/CANCELED/EXPIRED. `externalReference` = id do pedido.
   */
  async createCheckout(input: {
    value: number
    orderId: string
    itemName: string
    itemDescription?: string
    installments?: number
    successUrl: string
    cancelUrl: string
    expiredUrl?: string
    customerId?: string
    split?: Array<{ walletId: string; fixedValue: number }>
  }): Promise<{ id: string; link: string; status: string }> {
    const value = Math.round(input.value * 100) / 100
    const maxInst = input.installments && input.installments > 1 ? Math.min(input.installments, 21) : 1
    const data = await this.api<any>('POST', '/checkouts', {
      billingTypes: ['CREDIT_CARD'],
      // O cliente já escolheu as parcelas no app (com ou sem juros). Parcelado = só
      // INSTALLMENT: o total cobrado já tem o juros e o split vai por totalFixedValue.
      chargeTypes: maxInst > 1 ? ['INSTALLMENT'] : ['DETACHED'],
      minutesToExpire: 60,
      callback: {
        successUrl: input.successUrl,
        cancelUrl: input.cancelUrl,
        ...(input.expiredUrl ? { expiredUrl: input.expiredUrl } : {}),
      },
      items: [{ name: input.itemName.slice(0, 30), description: input.itemDescription, quantity: 1, value }],
      externalReference: input.orderId,
      ...(maxInst > 1 ? { installment: { maxInstallmentCount: maxInst } } : {}),
      ...(input.customerId ? { customer: input.customerId } : {}),
      // No parcelado o fixedValue valeria POR PARCELA (o Asaas bloqueia o split por
      // divergência); totalFixedValue reparte o valor da loja sobre o total.
      ...(input.split?.length
        ? { splits: maxInst > 1
            ? input.split.map((x) => ({ walletId: x.walletId, totalFixedValue: x.fixedValue }))
            : input.split }
        : {}),
    })
    return { id: data.id, link: data.link, status: data.status }
  }

  /** Consulta o status de um Checkout (poll quando o webhook se perde). */
  async getCheckout(id: string): Promise<{ id: string; status: string }> {
    const data = await this.api<any>('GET', `/checkouts/${id}`)
    return { id: data.id, status: data.status }
  }

  // ── SUBCONTAS (split por loja) ──────────────────────────────────────────────────

  /**
   * Cria uma SUBCONTA (conta filha) do Asaas pra uma loja. A conta-mãe (plataforma)
   * precisa ser CNPJ. Retorna walletId (usado no split) e apiKey (usada pra sacar da
   * subconta) — a apiKey só volta AQUI, não dá pra recuperar depois: cifrar e guardar.
   */
  async createAccount(input: {
    name: string
    email: string
    cpfCnpj: string
    mobilePhone: string
    incomeValue: number
    address: string
    addressNumber: string
    province: string
    postalCode: string
    companyType?: string
    birthDate?: string
    complement?: string
  }): Promise<{ id: string; walletId: string; apiKey: string }> {
    const data = await this.api<any>('POST', '/accounts', {
      name: input.name,
      email: input.email,
      cpfCnpj: (input.cpfCnpj || '').replace(/\D/g, ''),
      mobilePhone: (input.mobilePhone || '').replace(/\D/g, ''),
      incomeValue: input.incomeValue,
      address: input.address,
      addressNumber: input.addressNumber,
      province: input.province,
      postalCode: (input.postalCode || '').replace(/\D/g, ''),
      ...(input.companyType ? { companyType: input.companyType } : {}),
      ...(input.birthDate ? { birthDate: input.birthDate } : {}),
      ...(input.complement ? { complement: input.complement } : {}),
    })
    return { id: data.id, walletId: data.walletId, apiKey: data.apiKey }
  }

  // ── VERIFICAÇÃO DA SUBCONTA (documentos) ───────────────────────────────────────

  /** Situação cadastral da subconta: cada campo é PENDING | AWAITING_APPROVAL | APPROVED | REJECTED. */
  async getAccountStatus(subaccountKey: string): Promise<AsaasAccountStatus> {
    const d = await this.api<any>('GET', '/myAccount/status', undefined, subaccountKey)
    return {
      commercialInfo: d.commercialInfo ?? null,
      bankAccountInfo: d.bankAccountInfo ?? null,
      documentation: d.documentation ?? null,
      general: d.general ?? null,
    }
  }

  /**
   * Documentos que o Asaas pede da subconta. Grupo com onboardingUrl só pode ser enviado
   * pelo link do Asaas (selfie/prova de vida) — o envio por API é recusado.
   */
  async getAccountDocuments(subaccountKey: string): Promise<{ rejectReasons: string | null; groups: AsaasDocumentGroup[] }> {
    const d = await this.api<any>('GET', '/myAccount/documents', undefined, subaccountKey)
    const groups: AsaasDocumentGroup[] = (Array.isArray(d?.data) ? d.data : []).map((g: any) => ({
      id: String(g.id),
      type: String(g.type ?? 'CUSTOM'),
      status: String(g.status ?? 'NOT_SENT'),
      title: String(g.title ?? 'Documento'),
      description: g.description ? String(g.description) : null,
      responsible: g.responsible?.name ? String(g.responsible.name) : null,
      onboardingUrl: g.onboardingUrl ? String(g.onboardingUrl) : null,
    }))
    return { rejectReasons: d?.rejectReasons ?? null, groups }
  }

  /** Envia o arquivo de um grupo de documentos (substitui o anterior do mesmo grupo). */
  async uploadAccountDocument(
    subaccountKey: string,
    groupId: string,
    file: { buffer: Buffer; filename: string; mimetype: string },
    type: string,
  ): Promise<{ id: string; status: string }> {
    const form = new FormData()
    form.append('documentFile', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.filename)
    form.append('type', type)
    const d = await this.api<any>('POST', `/myAccount/documents/${encodeURIComponent(groupId)}`, form, subaccountKey)
    return { id: String(d.id), status: String(d.status ?? 'PENDING') }
  }

  /** Saldo disponível de uma conta (usa a apiKey da subconta pra a carteira da loja). */
  async getBalance(apiKey: string): Promise<number> {
    const res = await fetch(`${this.baseUrl}/finance/balance`, {
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'TaBarato', access_token: apiKey },
    })
    const data: any = await res.json().catch(() => ({}))
    if (!res.ok) {
      this.logger.error(`getBalance falhou: ${data?.errors?.[0]?.description || res.status}`)
      throw new Error('Não foi possível consultar o saldo.')
    }
    return Number(data.balance ?? 0)
  }

  /**
   * Cria uma transferência PIX para a chave do entregador. ASSÍNCRONO: o retorno
   * só diz que foi criada; o status final (DONE/FAILED) chega pelo webhook.
   * `externalReference` = id do nosso saque (idempotência/rastreio).
   */
  async createPixTransfer(input: {
    value: number
    pixAddressKey: string
    pixAddressKeyType?: string | null
    externalReference: string
    description?: string
    apiKey?: string // sobrescreve a key (ex.: saque da SUBCONTA da loja); default = plataforma
  }): Promise<AsaasTransferResult> {
    const apiKey = input.apiKey || this.config.get<string>('ASAAS_API_KEY')
    if (!apiKey) throw new Error('ASAAS_API_KEY não configurada')

    const res = await fetch(`${this.baseUrl}/transfers`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'TaBarato',
        access_token: apiKey,
      },
      body: JSON.stringify({
        value: input.value,
        pixAddressKey: input.pixAddressKey,
        pixAddressKeyType: input.pixAddressKeyType ?? undefined,
        operationType: 'PIX',
        description: input.description,
        externalReference: input.externalReference,
      }),
    })

    const data: any = await res.json().catch(() => ({}))
    if (!res.ok) {
      const msg = data?.errors?.[0]?.description || `Falha na transferência Asaas (HTTP ${res.status})`
      this.logger.error(`createPixTransfer failed: ${msg}`)
      throw new Error(msg)
    }
    // authorized=false → a conta exige token SMS por transferência (precisa configurar
    // autorização automática no painel do Asaas p/ ser 100% automático).
    if (data.authorized === false) {
      this.logger.warn(`Transferência ${data.id} criada mas NÃO autorizada (aguardando token SMS no painel Asaas).`)
    }
    return { id: data.id, status: data.status, authorized: data.authorized ?? true }
  }

  /**
   * Valida o token do webhook do Asaas (header asaas-access-token). FAIL-CLOSED em
   * produção: sem token configurado, rejeita (não deixa o webhook anônimo). Comparação
   * timing-safe pra não vazar o token por análise de tempo.
   */
  isWebhookAuthorized(token: string | undefined, kind: 'payments' | 'transfers' | 'authorize' = 'payments'): boolean {
    // O painel do Asaas gera um token PRÓPRIO para cada webhook. Cada endpoint aceita o
    // token dele; ASAAS_WEBHOOK_TOKEN segue valendo como token único (configuração antiga).
    const specific = {
      payments: ['ASAAS_WEBHOOK_TOKEN_PAYMENTS'],
      transfers: ['ASAAS_WEBHOOK_TOKEN_TRANSFERS'],
      // A validação de saque pode ter token próprio; sem ele, usa o das transferências.
      authorize: ['ASAAS_WEBHOOK_TOKEN_AUTHORIZE', 'ASAAS_WEBHOOK_TOKEN_TRANSFERS'],
    }[kind]
    const expected = [...specific, 'ASAAS_WEBHOOK_TOKEN']
      .map((k) => this.config.get<string>(k))
      .find((v) => !!v)
    if (!expected) {
      // Em produção, sem segredo configurado = fecha (igual ao webhook do Mercado Pago).
      if (this.config.get<string>('NODE_ENV') === 'production') {
        this.logger.error(`Token do webhook Asaas (${kind}) ausente em produção — webhook rejeitado`)
        return false
      }
      return true // dev/sandbox: sem token, não bloqueia
    }
    if (!token) return false
    const a = Buffer.from(token)
    const b = Buffer.from(expected)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }
}

export interface AsaasAccountStatus {
  commercialInfo: string | null
  bankAccountInfo: string | null
  documentation: string | null
  general: string | null
}

export interface AsaasDocumentGroup {
  id: string
  type: string
  status: string // NOT_SENT | PENDING | APPROVED | REJECTED | IGNORED
  title: string
  description: string | null
  responsible: string | null
  onboardingUrl: string | null
}
