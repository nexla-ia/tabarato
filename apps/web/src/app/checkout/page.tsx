'use client'
import { useState, useEffect, useRef, FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { Zap, CreditCard, Copy, Check, Clock, ShoppingBag, Store, ArrowLeft, Truck } from 'lucide-react'
import { Navbar } from '@/components/Navbar'
import { api } from '@/lib/api'
import { useCartStore } from '@/stores/cart'
import { promoDiscountFor } from '@/lib/promo'
import { useAuth } from '@/hooks/useAuth'
import { validateCardForm, validateCpf } from '@/lib/cardValidation'
import { geocodeAddress } from '@/lib/geocoding'
import Image from 'next/image'
import Script from 'next/script'
import styles from './page.module.css'
import { CardTerms, DEFAULT_CARD_TERMS, installmentPlan, maxInstallmentsFor } from '@/lib/parcelas'
import { AvisoAsaas } from '@/components/SeloAsaas'

declare global {
  interface Window { MP_DEVICE_SESSION_ID?: string }
}

const MP_PUBLIC_KEY = process.env.NEXT_PUBLIC_MP_PUBLIC_KEY ?? ''

function fmtBRL(v: number | string) { return `R$ ${Number(v ?? 0).toFixed(2).replace('.', ',')}` }
function fmtCpf(v: string) { return v.replace(/\D/g,'').slice(0,11).replace(/(\d{3})(\d{3})(\d{3})(\d{2})/,'$1.$2.$3-$4') }
function fmtCard(v: string) { return v.replace(/\D/g,'').slice(0,16).replace(/(.{4})/g,'$1 ').trim() }
function fmtExpiry(v: string) { const d = v.replace(/\D/g,'').slice(0,4); return d.length > 2 ? `${d.slice(0,2)}/${d.slice(2)}` : d }
function fmtCountdown(ms: number) {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

type PayMethod = 'PIX' | 'CREDIT_CARD' | 'DEBIT_CARD'

interface Address { id: string; label: string; street: string; number: string; district: string; city: string }

async function tokenizeCard(data: { cardNumber: string; cvv: string; expiryMonth: string; expiryYear: string; holderName: string; cpf: string }) {
  const res = await fetch(`https://api.mercadopago.com/v1/card_tokens?public_key=${MP_PUBLIC_KEY}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      card_number: data.cardNumber.replace(/\s/g,''),
      security_code: data.cvv,
      expiration_month: parseInt(data.expiryMonth),
      expiration_year: parseInt(data.expiryYear.length === 2 ? `20${data.expiryYear}` : data.expiryYear),
      cardholder: { name: data.holderName.toUpperCase(), identification: { type: 'CPF', number: data.cpf.replace(/\D/g,'') } },
    }),
  })
  const json = await res.json()
  if (!res.ok || !json.id) throw new Error(json.cause?.[0]?.description ?? 'Erro ao tokenizar cartão')
  return json.id as string
}


export default function CheckoutPage() {
  const router = useRouter()
  const { stores, clear } = useCartStore()
  const { user, ready } = useAuth()

  const total = () => stores.reduce((acc, s) => acc + s.items.reduce((a, i) => a + i.price * i.quantity, 0), 0)
  const promoTotal = () => Math.round(stores.reduce((acc, s) =>
    acc + s.items.reduce((a, i) => a + promoDiscountFor(i.quantity, i.price, i.promoBuyQty, i.promoPayQty), 0), 0) * 100) / 100

  // Chave de idempotência: estável entre retries do mesmo checkout (evita pedido duplicado)
  const idemKey = useRef(`${Date.now()}-${Math.random().toString(36).slice(2)}`)

  // Exige login pra finalizar o pedido — volta pro checkout após autenticar.
  useEffect(() => {
    if (ready && !user) router.push('/login?redirect=/checkout')
  }, [ready, user, router])

  const [addresses, setAddresses] = useState<Address[]>([])
  const [selectedAddr, setSelectedAddr] = useState('')
  const [payMethod, setPayMethod] = useState<PayMethod>('PIX')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // Fidelidade: 100 pontos = R$10, resgate só em blocos de 100.
  const [loyaltyPoints, setLoyaltyPoints] = useState(0)
  const [pointsToRedeem, setPointsToRedeem] = useState(0)

  // Agendamento (opcional): entrega imediata por padrão.

  // Card fields
  const [cardNumber, setCardNumber] = useState('')
  const [cardHolder, setCardHolder] = useState('')
  const [cardExpiry, setCardExpiry] = useState('')
  const [cardCvv, setCardCvv] = useState('')
  const [cardCpf, setCardCpf] = useState('')
  const [installments, setInstallments] = useState(1)
  // Parcelamento: até quantas vezes e a partir de quando tem juros (admin > Preços).
  const [cardTerms, setCardTerms] = useState<CardTerms>(DEFAULT_CARD_TERMS)
  useEffect(() => {
    api.get('/config/pricing').then(({ data }) => { if (data?.card) setCardTerms(data.card) }).catch(() => {})
  }, [])

  // Provedor de pagamento (backend). Asaas: exige CPF no PIX; cartão vai pro Checkout
  // hospedado (redireciona pra página do Asaas, sem formulário de cartão aqui).
  const [asaasPix, setAsaasPix] = useState(false)
  const [cardCheckout, setCardCheckout] = useState(false)
  // Juros nosso só no cartão pelo Asaas (no Mercado Pago o próprio MP cuida disso).
  // Formas de pagamento que cada loja aceita (o lojista escolhe: só PIX, ou até Nx).
  const [storePay, setStorePay] = useState<Record<string, { name: string; acceptsCard: boolean; maxInstallments: number | null }>>({})
  const storeCaps = Object.values(storePay).map((p) => p.maxInstallments).filter((n): n is number => typeof n === 'number' && n >= 1)
  const cappedTerms: CardTerms = storeCaps.length
    ? { ...cardTerms, maxInstallments: Math.max(1, Math.min(cardTerms.maxInstallments, ...storeCaps)) }
    : cardTerms
  const termsShown: CardTerms = cardCheckout
    ? cappedTerms
    : { ...cappedTerms, interestMonthlyPct: 0, freeInstallments: cappedTerms.maxInstallments }
  const [pixCpf, setPixCpf] = useState('')
  useEffect(() => {
    api.get('/payments/config')
      .then(({ data }) => { setAsaasPix(data?.pix === 'ASAAS'); setCardCheckout(data?.card === 'ASAAS') })
      .catch(() => {})
  }, [])
  useEffect(() => {
    if ((user as any)?.cpf && !pixCpf) setPixCpf(fmtCpf((user as any).cpf))
  }, [user])

  // New address
  const [showAddrForm, setShowAddrForm] = useState(false)
  const [addrForm, setAddrForm] = useState({ label: 'Casa', street: '', number: '', district: '', city: 'Vilhena', state: 'RO', zipCode: '', lat: -12.7406, lng: -60.1478 })
  const [savingAddr, setSavingAddr] = useState(false)

  // PIX result — 1 pagamento pode cobrir vários pedidos (1 por loja)
  const [pixResult, setPixResult] = useState<{
    orderIds: string[]; pixCode: string; pixQrBase64?: string
    totalAmount?: number; pixExpiresAt?: string
  } | null>(null)
  const [pixCopied, setPixCopied] = useState(false)
  // Só conta o relógio enquanto a tela do PIX está aberta — sem isso o
  // interval ficaria rodando à toa durante o resto do checkout.
  const [pixNow, setPixNow] = useState(() => Date.now())
  useEffect(() => {
    if (!pixResult?.pixExpiresAt) return
    const t = setInterval(() => setPixNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [pixResult?.pixExpiresAt])
  const [polling, setPolling] = useState(false)
  const [storeCoords, setStoreCoords] = useState<Record<string, { lat: number; lng: number }>>({})
  // Taxa de entrega por loja vinda do BACKEND (reflete a config de preços atual).
  // Chave = feeKey(loja, entrega pela loja?) — muda de cotação se o carrinho mudar de modo.
  const [storeFees, setStoreFees] = useState<Record<string, number>>({})
  // Loja com algum item "Entrega feita pela loja" → a própria loja entrega o pedido
  // dela, cobrando a taxa que ela definiu (o servidor decide igual).
  const storeDelivers = (s: { items: { storeDelivery?: boolean }[] }) => s.items.some((i) => i.storeDelivery)
  const feeKey = (storeId: string, sd: boolean) => `${storeId}|${sd ? 'loja' : 'app'}`

  const isCard = payMethod === 'CREDIT_CARD' || payMethod === 'DEBIT_CARD'
  // Loja que aceita só PIX trava o cartão no pedido todo (o servidor recusa igual).
  const onlyPixStores = stores.filter((s) => storePay[s.storeId]?.acceptsCard === false)
    .map((s) => storePay[s.storeId]?.name || s.storeName || 'Uma loja')
  const cardBlocked = onlyPixStores.length > 0
  useEffect(() => {
    if (cardBlocked && isCard) setPayMethod('PIX')
  }, [cardBlocked, isCard])
  // Teto do cliente é só uma estimativa (o back é quem valida de verdade): não
  // deixa resgatar mais pontos do que o saldo, nem mais que ~o subtotal em blocos de 100.
  // Fidelidade só pode cobrir o que resta APÓS promoção e cupom (senão a UI mostra
  // mais desconto do que o backend aplica). Bloco de 100 pts = R$10.
  const couponsTotal = stores.reduce((acc, s) => acc + (s.coupon?.discount ?? 0), 0)
  const netPayable = Math.max(0, total() - promoTotal() - couponsTotal)
  const maxRedeemable = Math.min(loyaltyPoints, Math.floor(netPayable / 10) * 100)

  // Frete real por loja (10 + 2/km) — precisa das coords da loja + do endereço.
  const selAddr = addresses.find((a) => a.id === selectedAddr)
  const perStoreDelivery = stores.map((s) => {
    // Taxa vem do backend (cotação). Enquanto não chega, delivery = null (a UI
    // trata como "calculando" e não deixa fechar sem a entrega conhecida).
    const byStore = storeDelivers(s)
    const fee = storeFees[feeKey(s.storeId, byStore)]
    const delivery = (selAddr as any)?.lat != null && fee != null ? fee : null
    return { delivery, freeShip: !!s.coupon?.freeShipping, byStore }
  })
  const onlyStoreDelivers = stores.length === 1 && !!perStoreDelivery[0]?.byStore
  const deliveryKnown = !!selAddr && perStoreDelivery.length > 0 && perStoreDelivery.every((x) => x.delivery != null)
  const deliveryCharged = deliveryKnown
    ? Math.round(perStoreDelivery.reduce((a, x) => a + (x.freeShip ? 0 : (x.delivery ?? 0)), 0) * 100) / 100
    : 0
  const loyaltyDiscount = (pointsToRedeem / 100) * 10
  // Subtotal já líquido de promoção e cupom, mas ainda SEM a entrega nem os
  // pontos de fidelidade (a fidelidade só é escolhida mais abaixo, depois da
  // entrega). Existe só pra deixar a conta rastreável na tela — sem essa linha
  // o cliente via "Subtotal" cheio, depois "Cupom -R$X" e tinha que subtrair
  // de cabeça pra saber quanto ia entrar na entrega.
  const productSubtotal = Math.max(0, Math.round((total() - promoTotal() - couponsTotal) * 100) / 100)
  const productNet = Math.max(0, Math.round((total() - promoTotal() - couponsTotal - loyaltyDiscount) * 100) / 100)
  const estimatedTotal = Math.round((productNet + deliveryCharged) * 100) / 100
  // Crédito: o total ganha juros se parcelar acima das parcelas sem juros.
  const isCredit = payMethod === 'CREDIT_CARD'
  const maxInst = maxInstallmentsFor(estimatedTotal, termsShown)
  const instCount = isCredit ? Math.max(1, Math.min(installments, maxInst)) : 1
  const plan = installmentPlan(estimatedTotal, instCount, termsShown)
  const payTotal = isCredit ? plan.chargedTotal : estimatedTotal

  useEffect(() => {
    api.get<Address[]>('/users/me/addresses').then(r => {
      setAddresses(r.data)
      if (r.data.length > 0) setSelectedAddr(r.data.find(a => (a as any).isDefault)?.id ?? r.data[0].id)
    }).catch(() => {})

    api.get<{ points: number }>('/users/me/loyalty').then(r => setLoyaltyPoints(r.data.points)).catch(() => {})
  }, [])

  // Coordenadas de cada loja do carrinho — pra estimar o frete real (10 + 2/km) por
  // loja e mostrar um total confiável (o backend cobra por esse mesmo cálculo).
  const storeIdsKey = stores.map(s => s.storeId).join(',')
  useEffect(() => {
    const ids = [...new Set(stores.map(s => s.storeId))]
    ids.forEach((id) => {
      if (storeCoords[id]) return
      api.get(`/stores/${id}`).then((r) => {
        const { lat, lng, acceptsCard, maxInstallments, name } = r.data ?? {}
        setStorePay((prev) => ({ ...prev, [id]: { name: name ?? '', acceptsCard: acceptsCard !== false, maxInstallments: typeof maxInstallments === 'number' ? maxInstallments : null } }))
        if (typeof lat === 'number' && typeof lng === 'number') {
          setStoreCoords((prev) => ({ ...prev, [id]: { lat, lng } }))
        }
      }).catch(() => {})
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeIdsKey])

  // Cotação da taxa de entrega no BACKEND (loja → endereço) — mantém o valor
  // exibido igual ao cobrado, mesmo quando o admin muda os preços.
  const coordsKey = Object.entries(storeCoords).map(([k, v]) => `${k}:${v.lat},${v.lng}`).join('|')
  const storeDeliveryKey = stores.map((s) => feeKey(s.storeId, storeDelivers(s))).join(',')
  useEffect(() => {
    const addr = addresses.find((a) => a.id === selectedAddr) as any
    if (!addr || addr.lat == null || addr.lng == null) return
    stores.forEach((s) => {
      const c = storeCoords[s.storeId]
      const byStore = storeDelivers(s)
      // Entrega pela loja: o servidor usa a posição e a taxa da própria loja.
      if (!c && !byStore) return
      const extra = byStore ? `&storeId=${s.storeId}&storeDelivery=1` : ''
      api.get(`/orders/delivery-quote?storeLat=${c?.lat ?? ''}&storeLng=${c?.lng ?? ''}&lat=${addr.lat}&lng=${addr.lng}${extra}`)
        .then((r) => {
          const fee = Number(r.data?.deliveryFee)
          if (Number.isFinite(fee)) setStoreFees((prev) => ({ ...prev, [feeKey(s.storeId, byStore)]: fee }))
        }).catch(() => {})
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAddr, storeIdsKey, coordsKey, storeDeliveryKey])

  // PIX: verifica o pagamento automaticamente (o webhook pode demorar/faltar). Se
  // o backend marcar como pago → vai pro pedido; se expirar/recusar (FAILED) → avisa.
  useEffect(() => {
    if (!pixResult) return
    const iv = setInterval(async () => {
      try {
        const { data } = await api.get(`/payments/orders/${pixResult.orderIds[0]}/sync`)
        if (data?.status === 'PAID') {
          clearInterval(iv)
          router.push(pixResult.orderIds.length === 1 ? `/orders/${pixResult.orderIds[0]}` : '/orders')
        } else if (data?.status === 'FAILED') {
          clearInterval(iv)
          setError('O pagamento PIX não foi confirmado (expirou ou foi recusado). Refaça o pedido.')
        }
      } catch { /* rede instável: tenta de novo no próximo tick */ }
    }, 5000)
    return () => clearInterval(iv)
  }, [pixResult, router])

  async function saveAddress(e: FormEvent) {
    e.preventDefault()
    setSavingAddr(true)
    try {
      // Geocodifica o endereço digitado — sem isso, taxa de entrega e taxa do
      // entregador são calculadas com base num ponto fixo (centro de Vilhena)
      // em vez da distância real até a casa do cliente. Falha na geocodificação
      // não bloqueia o cadastro: cai no fallback já preenchido em addrForm.
      const query = `${addrForm.street}, ${addrForm.number}, ${addrForm.district}, ${addrForm.city} - ${addrForm.state}, ${addrForm.zipCode}, Brasil`
      const coords = await geocodeAddress(query)
      const { data } = await api.post<Address>('/users/me/addresses', {
        ...addrForm,
        ...(coords ?? {}),
        isDefault: addresses.length === 0,
      })
      setAddresses(prev => [...prev, data])
      setSelectedAddr(data.id)
      setShowAddrForm(false)
    } catch (err: any) {
      setError(err.response?.data?.message ?? 'Erro ao salvar endereço')
    } finally { setSavingAddr(false) }
  }

  /**
   * Onde o navegador está agora. A loja só vende para quem está na região dela
   * (barra quem está em outra cidade e põe um endereço daqui); o servidor confere.
   * Recusou ou demorou: segue sem, e o servidor decide (EXIGIR_LOCAL_NA_COMPRA).
   */
  function localDoAparelho(): Promise<{ lat: number; lng: number } | null> {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return Promise.resolve(null)
    return new Promise((resolve) => {
      navigator.geolocation.getCurrentPosition(
        (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
        () => resolve(null),
        { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
      )
    })
  }

  async function handleSubmit() {
    if (!selectedAddr) { setError('Selecione um endereço de entrega'); return }
    if (stores.length === 0) { setError('Carrinho vazio'); return }

    // No modo Checkout (Asaas) o cartão é preenchido na página do Asaas — sem validação aqui.
    if (isCard && !cardCheckout) {
      if (!cardHolder.trim()) { setError('Nome no cartão obrigatório'); return }
      const cardErrors = validateCardForm({ cardNumber, expiry: cardExpiry, cvv: cardCvv, cpf: cardCpf })
      const firstError = cardErrors.cardNumber ?? cardErrors.expiry ?? cardErrors.cvv ?? cardErrors.cpf
      if (firstError) { setError(firstError); return }
    }
    // PIX via Asaas exige o CPF do pagador pra emitir a cobrança.
    if (!isCard && asaasPix && !validateCpf(pixCpf)) {
      setError(pixCpf ? 'CPF inválido. Confira os números.' : 'Informe seu CPF para pagar com PIX.')
      return
    }

    setLoading(true); setError('')
    try {
      const aparelho = await localDoAparelho()
      let cardToken: string | undefined
      if (isCard && !cardCheckout) {
        const [month, year] = cardExpiry.split('/')
        cardToken = await tokenizeCard({ cardNumber, cvv: cardCvv, expiryMonth: month.trim(), expiryYear: year.trim(), holderName: cardHolder, cpf: cardCpf })
      }

      // Carrinho multi-loja: 1 grupo por loja, todos sob 1 pagamento (createMulti no back).
      const { data } = await api.post('/orders', {
        groups: stores.map(s => ({
          storeId: s.storeId,
          items: s.items.map(i => ({ productId: i.productId, variationId: i.variationId, quantity: i.quantity })),
          couponCode: s.coupon?.code,
        })),
        addressId: selectedAddr,
        paymentMethod: payMethod,
        cardToken,
        installments: isCredit ? instCount : undefined,
        // Total que o cliente viu (com juros) — o servidor confere antes de cobrar.
        expectedTotal: isCredit ? payTotal : undefined,
        payerCpf: isCard ? cardCpf : (asaasPix ? pixCpf : undefined),
        idempotencyKey: idemKey.current,
        // Fingerprint do dispositivo (security.js do MP) — reduz recusa de cartão
        // por antifraude (cc_rejected_high_risk). Só existe depois do script carregar.
        deviceId: typeof window !== 'undefined' ? window.MP_DEVICE_SESSION_ID : undefined,
        pointsToRedeem: pointsToRedeem > 0 ? pointsToRedeem : undefined,
        deviceLat: aparelho?.lat,
        deviceLng: aparelho?.lng,
      })

      const orders: { id: string }[] = data.orders
      clear()

      // Cartão via Checkout Asaas: redireciona pra página segura do Asaas. Ao voltar
      // (successUrl → /orders/:id), a tela do pedido confirma pelo status.
      if (data.payment?.checkoutUrl) {
        window.location.href = data.payment.checkoutUrl
        return
      }

      if (payMethod === 'PIX' && data.payment?.pixCode) {
        setPixResult({
          orderIds: orders.map(o => o.id), pixCode: data.payment.pixCode, pixQrBase64: data.payment.pixQrBase64,
          totalAmount: data.payment.amount != null ? Number(data.payment.amount) : undefined,
          pixExpiresAt: data.payment.pixExpiresAt,
        })
      } else if (orders.length === 1) {
        router.push(`/orders/${orders[0].id}`)
      } else {
        router.push('/orders')
      }
    } catch (err: any) {
      setError(err.response?.data?.message ?? err.message ?? 'Não foi possível finalizar o pedido')
      // Regenera a chave: o backend recusa reenvio da MESMA chave após uma tentativa
      // morta (cartão recusado / PIX falho). Sem isso o cliente trava até recarregar.
      idemKey.current = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    } finally { setLoading(false) }
  }

  async function handleCheckPix() {
    if (!pixResult) return
    setPolling(true)
    try {
      const { data } = await api.get(`/payments/orders/${pixResult.orderIds[0]}/sync`)
      if (data?.status === 'PAID') {
        router.push(pixResult.orderIds.length === 1 ? `/orders/${pixResult.orderIds[0]}` : '/orders')
      } else {
        setError('Pagamento ainda não confirmado. Aguarde alguns instantes.')
      }
    } catch {} finally { setPolling(false) }
  }

  function copyPix() {
    navigator.clipboard.writeText(pixResult?.pixCode ?? '')
    setPixCopied(true)
    setTimeout(() => setPixCopied(false), 2500)
  }

  // Lojista não compra pela própria conta — evita autocompra/manipulação de
  // reputação (mesma vedação que marketplaces como o Mercado Livre têm pra
  // vendedor). O back já recusa o pedido de qualquer forma; travar aqui evita
  // deixar a pessoa preencher endereço/pagamento inteiros só pra falhar no fim.
  if (user && user.role === 'STORE_OWNER') {
    return (
      <>
        <Navbar />
        <div className={styles.pixPage}>
          <div className={styles.pixCard}>
            <div className={styles.pixHead}>
              <span className={styles.pixBadge}><Store size={20} /></span>
              <div className={styles.pixHeadText}>
                <h2 className={styles.pixTitle}>Contas de loja não compram</h2>
              </div>
            </div>
            <p className={styles.pixSub}>
              Sua conta é de lojista. Pra fazer pedidos como cliente, entre com uma conta de comprador separada.
            </p>
            <button className={styles.confirmBtn} onClick={() => router.push('/')}>
              <ArrowLeft size={16} /> Voltar ao início
            </button>
          </div>
        </div>
      </>
    )
  }

  // PIX screen
  if (pixResult) {
    const orderHref = pixResult.orderIds.length === 1 ? `/orders/${pixResult.orderIds[0]}` : '/orders'
    const refLabel = pixResult.orderIds.length === 1
      ? `#${pixResult.orderIds[0].slice(-6).toUpperCase()}`
      : pixResult.orderIds.map(id => `#${id.slice(-6).toUpperCase()}`).join(' · ')
    const expiresAtMs = pixResult.pixExpiresAt ? new Date(pixResult.pixExpiresAt).getTime() : null
    const remainingMs = expiresAtMs != null ? expiresAtMs - pixNow : null
    const expired = remainingMs != null && remainingMs <= 0
    // Prazo é de 10min (PIX_EXPIRATION_MINUTES na API) — últimos 2min como aviso
    // urgente, proporcional ao que era "últimos 5 de 30" antes de encurtar o prazo.
    const urgent = remainingMs != null && remainingMs > 0 && remainingMs <= 2 * 60_000

    return (
      <>
        <Navbar />
        <div className={styles.pixPage}>
          <div className={styles.pixCard}>
            <div className={styles.pixHead}>
              <span className={styles.pixBadge}><Zap size={20} /></span>
              <div className={styles.pixHeadText}>
                <h2 className={styles.pixTitle}>
                  {pixResult.orderIds.length > 1 ? `${pixResult.orderIds.length} pedidos criados` : 'Pedido criado'}
                </h2>
                <span className={styles.pixRef}>{refLabel}</span>
              </div>
            </div>

            {pixResult.totalAmount != null && (
              <div className={styles.pixAmount}>
                <span className={styles.pixAmountLabel}>Total a pagar via PIX</span>
                <span className={styles.pixAmountValue}>{fmtBRL(pixResult.totalAmount)}</span>
              </div>
            )}

            {expired ? (
              <div className={styles.pixExpired}>
                <Clock size={26} />
                <p className={styles.pixExpiredTitle}>Código PIX expirado</p>
                <p className={styles.pixExpiredSub}>
                  O prazo de 10 minutos pra pagar esse código acabou. O pedido continua registrado —
                  acompanhe o status ou fale com a loja pelo chat do pedido.
                </p>
                <a href={orderHref} className={styles.confirmBtn}>
                  <ShoppingBag size={16} /> Ver pedido
                </a>
              </div>
            ) : (
              <>
                {remainingMs != null && (
                  <div className={`${styles.pixTimer} ${urgent ? styles.pixTimerUrgent : ''}`}>
                    <Clock size={13} /> Expira em <strong>{fmtCountdown(remainingMs)}</strong>
                  </div>
                )}

                {pixResult.pixQrBase64 && (
                  <div className={styles.pixQrFrame}>
                    <Image src={`data:image/png;base64,${pixResult.pixQrBase64}`} alt="QR Code PIX" width={196} height={196} />
                  </div>
                )}
                <p className={styles.pixSub}>Escaneie com o app do seu banco ou copie o código abaixo</p>

                <button className={styles.copyBtn} onClick={copyPix}>
                  {pixCopied ? <><Check size={16} /> Copiado</> : <><Copy size={16} /> Copiar código PIX</>}
                </button>
                {error && <div className={styles.errorBox}>{error}</div>}
                <button className={styles.confirmBtn} onClick={handleCheckPix} disabled={polling}>
                  {polling ? 'Verificando...' : 'Já paguei — verificar pagamento'}
                </button>
                <a href={orderHref} className={styles.laterLink}>Ver pedido depois</a>
              </>
            )}
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      <Navbar />
      {/* Fingerprint do dispositivo pro antifraude do MP — carrega assim que a tela de pagamento abre */}
      <Script src="https://www.mercadopago.com/v2/security.js" strategy="afterInteractive" {...{ view: 'checkout' }} />
      <div className="container" style={{ padding: '32px 20px 60px', maxWidth: 680 }}>
        <h1 className={styles.title}>Finalizar pedido</h1>

        {/* Address */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}><span className={styles.stepNum}>1</span> Endereço de entrega</h2>
          {addresses.map(a => (
            <label key={a.id} className={`${styles.addrCard} ${selectedAddr === a.id ? styles.addrSelected : ''}`}>
              <input type="radio" name="addr" value={a.id} checked={selectedAddr === a.id} onChange={() => setSelectedAddr(a.id)} style={{ display: 'none' }} />
              <div className={styles.addrRadio}>{selectedAddr === a.id && <div className={styles.addrRadioInner} />}</div>
              <div>
                <div className={styles.addrLabel}>{a.label}</div>
                <div className={styles.addrLine}>{a.street}, {a.number} — {a.district}, {a.city}</div>
              </div>
            </label>
          ))}
          <button className={styles.addAddrBtn} onClick={() => setShowAddrForm(!showAddrForm)}>+ Adicionar endereço</button>

          {showAddrForm && (
            <form className={styles.addrForm} onSubmit={saveAddress}>
              {[
                { label: 'Identificação', key: 'label', placeholder: 'Ex: Casa', required: true },
                { label: 'CEP', key: 'zipCode', placeholder: '76980-000', required: true },
                { label: 'Rua', key: 'street', placeholder: 'Av. Major Amarante', required: true },
                { label: 'Número', key: 'number', placeholder: '123', required: true },
                { label: 'Bairro', key: 'district', placeholder: 'Centro', required: true },
                { label: 'Cidade', key: 'city', placeholder: 'Vilhena', required: true },
              ].map(f => (
                <div key={f.key} className={styles.field}>
                  <label className={styles.fieldLabel}>{f.label}</label>
                  <input className={styles.input} required={f.required} placeholder={f.placeholder} value={(addrForm as any)[f.key]} onChange={e => setAddrForm(p => ({ ...p, [f.key]: e.target.value }))} />
                </div>
              ))}
              <button type="submit" className={styles.saveAddrBtn} disabled={savingAddr}>{savingAddr ? 'Salvando...' : 'Salvar endereço'}</button>
            </form>
          )}
        </section>

        {/* Payment */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}><span className={styles.stepNum}>2</span> Forma de pagamento</h2>
          <div className={styles.pmGrid}>
            <button
              className={`${styles.pmCard} ${payMethod === 'PIX' ? styles.pmCardActive : ''}`}
              onClick={() => setPayMethod('PIX')}
            >
              <div className={styles.pmIcon} style={{ background: '#D1FAE5', color: '#059669' }}><Zap size={22} /></div>
              <div className={styles.pmLabel}>PIX</div>
              <div className={styles.pmDesc}>Aprovação na hora</div>
            </button>
            <button
              className={`${styles.pmCard} ${isCard ? styles.pmCardActive : ''}`}
              onClick={() => setPayMethod(isCard ? payMethod : 'CREDIT_CARD')}
              disabled={cardBlocked}
              style={cardBlocked ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
            >
              <div className={styles.pmIcon} style={{ background: '#DBEAFE', color: '#2563EB' }}><CreditCard size={22} /></div>
              <div className={styles.pmLabel}>Cartão</div>
              <div className={styles.pmDesc}>{cardBlocked ? 'Loja aceita só PIX' : 'Crédito ou débito'}</div>
            </button>
          </div>
          {cardBlocked && (
            <p style={{ color: '#9A8880', fontSize: 13, margin: '10px 2px 0' }}>
              {onlyPixStores.length === 1
                ? `${onlyPixStores[0]} recebe só por PIX.`
                : `${onlyPixStores.join(', ')} recebem só por PIX.`}
            </p>
          )}

          {!isCard && asaasPix && (
            <div className={styles.cardForm}>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>CPF do pagador</label>
                <input className={styles.input} value={pixCpf} onChange={e => setPixCpf(fmtCpf(e.target.value))} placeholder="000.000.000-00" maxLength={14} inputMode="numeric" />
                <span style={{ color: '#9A8880', fontSize: 12, marginTop: 4, display: 'block' }}>Necessário para gerar a cobrança PIX.</span>
              </div>
            </div>
          )}

          {isCard && cardCheckout && (
            <div className={styles.cardForm}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '4px 2px' }}>
                <CreditCard size={20} color="#2563EB" style={{ flexShrink: 0, marginTop: 2 }} />
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 2 }}>Pagamento seguro pelo Asaas</div>
                  <div style={{ color: '#6b7280', fontSize: 13 }}>Ao finalizar, você será levado à página segura do Asaas para informar os dados do cartão. Nenhum dado do cartão passa pelo Tá Barato.</div>
                </div>
              </div>
            </div>
          )}

          {isCard && !cardCheckout && (
            <div className={styles.cardForm}>
              <div className={styles.cardTypeToggle}>
                <button
                  type="button"
                  className={`${styles.cardTypeBtn} ${payMethod === 'CREDIT_CARD' ? styles.cardTypeBtnActive : ''}`}
                  onClick={() => setPayMethod('CREDIT_CARD')}
                >
                  Crédito
                </button>
                <button
                  type="button"
                  className={`${styles.cardTypeBtn} ${payMethod === 'DEBIT_CARD' ? styles.cardTypeBtnActive : ''}`}
                  onClick={() => setPayMethod('DEBIT_CARD')}
                >
                  Débito
                </button>
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Número do cartão</label>
                <input className={styles.input} value={cardNumber} onChange={e => setCardNumber(fmtCard(e.target.value))} placeholder="0000 0000 0000 0000" maxLength={19} />
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Nome no cartão</label>
                <input className={styles.input} value={cardHolder} onChange={e => setCardHolder(e.target.value)} placeholder="Como aparece no cartão" />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>Validade</label>
                  <input className={styles.input} value={cardExpiry} onChange={e => setCardExpiry(fmtExpiry(e.target.value))} placeholder="MM/AA" maxLength={5} />
                </div>
                <div className={styles.field}>
                  <label className={styles.fieldLabel}>CVV</label>
                  <input className={styles.input} value={cardCvv} onChange={e => setCardCvv(e.target.value.replace(/\D/g,'').slice(0,4))} placeholder="123" maxLength={4} type="password" />
                </div>
              </div>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>CPF do titular</label>
                <input className={styles.input} value={cardCpf} onChange={e => setCardCpf(fmtCpf(e.target.value))} placeholder="000.000.000-00" maxLength={14} />
              </div>
            </div>
          )}

          {isCredit && estimatedTotal > 0 && (
            <div className={styles.cardForm}>
              <div className={styles.field}>
                <label className={styles.fieldLabel}>Parcelas</label>
                <div className={styles.installRule}>
                  {maxInst <= 1
                    ? `Neste valor o cartão é só à vista (parcela mínima de ${fmtBRL(termsShown.minInstallmentValue)}).`
                    : termsShown.freeInstallments >= maxInst
                      ? `Até ${maxInst}x sem juros.`
                      : `Até ${Math.max(1, termsShown.freeInstallments)}x sem juros · de ${termsShown.freeInstallments + 1}x a ${maxInst}x com juros de ${termsShown.interestMonthlyPct.toFixed(2).replace('.', ',')}% ao mês.`}
                </div>
                {maxInst > 1 && (
                  <div className={styles.installRow}>
                    {Array.from({ length: maxInst }, (_, k) => k + 1).map(n => {
                      const free = n <= termsShown.freeInstallments
                      return (
                        <button key={n} type="button" className={`${styles.installChip} ${instCount===n ? styles.installChipActive : ''}`} onClick={() => setInstallments(n)}>
                          {n}x<span className={`${styles.installTag} ${free ? styles.installTagFree : ''}`}>{free ? 'sem juros' : 'c/ juros'}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
                <div className={styles.installHint}>
                  {instCount === 1
                    ? `À vista: ${fmtBRL(plan.chargedTotal)}`
                    : plan.interestFree
                      ? `${instCount}x de ${fmtBRL(plan.installmentValue)} sem juros · total ${fmtBRL(plan.chargedTotal)}`
                      : `${instCount}x de ${fmtBRL(plan.installmentValue)} · total ${fmtBRL(plan.chargedTotal)} (${fmtBRL(plan.interest)} de juros)`}
                </div>
                {cardCheckout && instCount > 1 && (
                  <div className={styles.installRule}>Na página do Asaas, escolha {instCount}x.</div>
                )}
              </div>
            </div>
          )}

          {(asaasPix || cardCheckout) && (
            <div style={{ marginTop: 14 }}>
              <AvisoAsaas texto="Pagamento processado pelo Asaas, instituição de pagamento autorizada pelo Banco Central." suporte />
            </div>
          )}
        </section>

        {/* Summary */}
        <section className={styles.section}>
          <h2 className={styles.sectionTitle}><span className={styles.stepNum}>3</span> Resumo</h2>
          <div className={styles.summaryCard}>
            {stores.map((s, si) => (
              <div key={s.storeId}>
                {stores.length > 1 && <div className={styles.summaryStoreLabel}>{s.storeName}</div>}
                {s.items.map(i => (
                  <div key={`${i.productId}-${i.variationId}`} className={styles.summaryItem}>
                    <span className={styles.summaryQty}>{i.quantity}x</span>
                    <span className={styles.summaryName}>{i.name}{i.variationName ? ` · ${i.variationName}` : ''}</span>
                    <span>{fmtBRL(i.price * i.quantity)}</span>
                  </div>
                ))}
                {s.coupon && (
                  <div className={styles.summaryRow}>
                    <span>Cupom {s.coupon.code}</span>
                    <span>{s.coupon.discount > 0 ? `-${fmtBRL(s.coupon.discount)}` : ''}{s.coupon.freeShipping ? (s.coupon.discount > 0 ? ' + frete grátis' : 'Frete grátis') : ''}</span>
                  </div>
                )}
                {stores.length > 1 && perStoreDelivery[si]?.byStore && (
                  <div className={styles.summaryRow}>
                    <span><Truck size={13} style={{ verticalAlign: -2 }} /> Entrega pela loja</span>
                    <span>{perStoreDelivery[si].delivery == null ? 'Calculando…'
                      : (perStoreDelivery[si].freeShip || perStoreDelivery[si].delivery === 0) ? 'Grátis'
                      : fmtBRL(perStoreDelivery[si].delivery!)}</span>
                  </div>
                )}
              </div>
            ))}
            <div className={styles.summaryDivider} />
            <div className={styles.summaryRow}>
              <span>Subtotal</span><span>{fmtBRL(total())}</span>
            </div>
            {promoTotal() > 0 && (
              <div className={styles.summaryRow} style={{ color: '#15803D', fontWeight: 700 }}>
                <span>🏷️ Promoções</span><span>-{fmtBRL(promoTotal())}</span>
              </div>
            )}
            {(promoTotal() > 0 || couponsTotal > 0) && (
              <div className={styles.summaryRow} style={{ fontWeight: 700 }}>
                <span>Total dos produtos</span><span>{fmtBRL(productSubtotal)}</span>
              </div>
            )}
            <div className={styles.summaryRow}>
              <span>{onlyStoreDelivers ? 'Entrega pela loja' : `Entrega${stores.length > 1 ? ` (${stores.length} lojas)` : ''}`}</span>
              <span>{!deliveryKnown ? 'Calculando…' : deliveryCharged === 0 ? 'Grátis' : fmtBRL(deliveryCharged)}</span>
            </div>

            {maxRedeemable >= 100 && (
              <>
                <div className={styles.summaryDivider} />
                <div className={styles.loyaltyRow}>
                  <div className={styles.loyaltyInfo}>
                    <span className={styles.loyaltyLabel}>Usar pontos de fidelidade</span>
                    <span className={styles.loyaltyBalance}>Saldo: {loyaltyPoints} pts (100 pts = R$10)</span>
                  </div>
                  <div className={styles.loyaltyStepper}>
                    <button
                      type="button" className={styles.loyaltyStepBtn}
                      onClick={() => setPointsToRedeem(p => Math.max(0, p - 100))}
                      disabled={pointsToRedeem <= 0}
                    >−</button>
                    <span className={styles.loyaltyStepVal}>{pointsToRedeem}</span>
                    <button
                      type="button" className={styles.loyaltyStepBtn}
                      onClick={() => setPointsToRedeem(p => Math.min(maxRedeemable, p + 100))}
                      disabled={pointsToRedeem >= maxRedeemable}
                    >+</button>
                  </div>
                </div>
                {pointsToRedeem > 0 && (
                  <div className={styles.summaryRow}>
                    <span>Desconto por pontos</span><span>-{fmtBRL(pointsToRedeem / 100 * 10)}</span>
                  </div>
                )}
              </>
            )}
            {deliveryKnown && isCredit && plan.interest > 0 && (
              <div className={styles.summaryRow}>
                <span>Juros do parcelamento ({instCount}x)</span><span>{fmtBRL(plan.interest)}</span>
              </div>
            )}
            <div className={styles.summaryDivider} />
            <div className={styles.summaryRow} style={{ fontWeight: 800, fontSize: 16 }}>
              <span>{deliveryKnown ? 'Total' : 'Total (sem entrega)'}</span>
              <span>{fmtBRL(deliveryKnown ? payTotal : productNet)}</span>
            </div>
            {deliveryKnown && isCredit && instCount > 1 && (
              <div className={styles.summaryRow} style={{ fontSize: 12, color: 'var(--muted, #999)' }}>
                <span>em {instCount}x de {fmtBRL(plan.installmentValue)}</span><span />
              </div>
            )}
            {!deliveryKnown && (
              <div className={styles.summaryRow} style={{ fontSize: 12, color: 'var(--muted, #999)' }}>
                <span>Entrega sendo calculada…</span><span />
              </div>
            )}
          </div>
        </section>

        {error && <div className={styles.errorBox}>{error}</div>}

        <button className={styles.submitBtn} onClick={handleSubmit} disabled={loading || (!!selectedAddr && !deliveryKnown)}>
          {loading ? 'Processando...' : (!!selectedAddr && !deliveryKnown) ? 'Calculando entrega…' : `Confirmar pedido${deliveryKnown ? ` · ${fmtBRL(payTotal)}` : ''}`}
        </button>
      </div>
    </>
  )
}
