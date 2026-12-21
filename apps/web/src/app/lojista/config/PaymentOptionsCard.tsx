'use client'
import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Calculator, Check, Wallet } from 'lucide-react'
import { api } from '@/lib/api'
import { brl } from '@/lib/legal'
import { Store } from '@/lib/types'
import { CardTerms, DEFAULT_CARD_TERMS, DEFAULT_PAYMENT_FEES, PaymentFees, storeReceives } from '@/lib/parcelas'
import styles from './page.module.css'

const pct = (v: number) => `${v.toFixed(2).replace('.', ',')}%`

/**
 * Formas de pagamento da loja: aceita cartão ou só PIX, até quantas vezes o cliente
 * parcela, e um simulador de quanto sobra de cada venda. Taxas e comissão vêm da API
 * (Admin › Preços), nunca escritas aqui. Espelha o componente do app.
 */
export function PaymentOptionsCard({ store }: { store?: Store }) {
  const qc = useQueryClient()
  const pricingQ = useQuery({
    queryKey: ['pricing-config'],
    queryFn: async () => (await api.get('/config/pricing')).data as {
      card?: CardTerms; paymentFees?: PaymentFees; platformCommissionPct?: number
    },
    staleTime: 5 * 60 * 1000,
  })
  const terms = pricingQ.data?.card ?? DEFAULT_CARD_TERMS
  const fees = pricingQ.data?.paymentFees ?? DEFAULT_PAYMENT_FEES
  const commissionPct = Number(pricingQ.data?.platformCommissionPct ?? 0)
  const platformMax = Math.max(1, Math.floor(terms.maxInstallments))

  const [acceptsCard, setAcceptsCard] = useState(true)
  const [maxInstallments, setMaxInstallments] = useState<number | null>(null)
  useEffect(() => {
    if (!store) return
    setAcceptsCard(store.acceptsCard !== false)
    setMaxInstallments(typeof store.maxInstallments === 'number' ? store.maxInstallments : null)
  }, [store])
  const chosen = Math.min(platformMax, maxInstallments ?? platformMax)

  const [valorTxt, setValorTxt] = useState('100,00')
  const valor = Number(valorTxt.replace(/\./g, '').replace(',', '.')) || 0

  const linhas = useMemo(() => {
    const out = [
      { key: 'pix', titulo: 'PIX', taxa: fees.pix > 0 ? brl(fees.pix) : 'sem taxa', r: storeReceives(valor, 'PIX', fees, commissionPct) },
    ]
    if (acceptsCard) {
      out.push({ key: '1x', titulo: 'Cartão à vista', taxa: `${pct(fees.cardPct1x)} + ${brl(fees.cardFixed)}`, r: storeReceives(valor, '1x', fees, commissionPct) })
      if (chosen >= 2) out.push({ key: '2-6', titulo: `Cartão 2x a ${Math.min(6, chosen)}x`, taxa: `${pct(fees.cardPct2to6)} + ${brl(fees.cardFixed)}`, r: storeReceives(valor, '2-6x', fees, commissionPct) })
      if (chosen >= 7) out.push({ key: '7-12', titulo: `Cartão 7x a ${chosen}x`, taxa: `${pct(fees.cardPct7to12)} + ${brl(fees.cardFixed)}`, r: storeReceives(valor, '7-12x', fees, commissionPct) })
    }
    return out
  }, [valor, fees, commissionPct, acceptsCard, chosen])

  const [saved, setSaved] = useState(false)
  const save = useMutation({
    mutationFn: async () => (await api.patch('/stores/my', { acceptsCard, maxInstallments })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['store-my'] })
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    },
  })

  const jurosDepois = terms.freeInstallments < chosen && terms.interestMonthlyPct > 0

  return (
    <div className={styles.card}>
      <div className={styles.mpHead}>
        <span className={styles.mpIcon}><Wallet size={20} /></span>
        <div>
          <div className={styles.mpTitle}>Formas de pagamento</div>
          <div className={styles.mpSub}>Escolha como seus clientes podem pagar e veja quanto você recebe de cada venda.</div>
        </div>
      </div>

      <label className={styles.payToggle}>
        <span>
          <span className={styles.payToggleTitle}>Aceitar cartão de crédito</span>
          <span className={styles.hint} style={{ display: 'block', marginTop: 2 }}>
            {acceptsCard ? 'Seus clientes pagam com PIX ou cartão.' : 'Seus clientes pagam só com PIX.'}
          </span>
        </span>
        <input
          id="accepts-card"
          type="checkbox"
          role="switch"
          className={styles.paySwitch}
          checked={acceptsCard}
          onChange={(e) => setAcceptsCard(e.target.checked)}
        />
      </label>

      {acceptsCard && (
        <>
          <span className={styles.label}>Parcelar em até</span>
          <div className={styles.asaasChips} role="radiogroup" aria-label="Parcelar em até">
            {Array.from({ length: platformMax }, (_, k) => k + 1).map((n) => (
              <button
                type="button"
                key={n}
                role="radio"
                aria-checked={chosen === n}
                className={`${styles.asaasChip} ${chosen === n ? styles.asaasChipActive : ''}`}
                onClick={() => setMaxInstallments(n === platformMax ? null : n)}
              >
                {n === 1 ? 'À vista' : `${n}x`}
              </button>
            ))}
          </div>
          <p className={styles.hint}>
            {chosen === 1
              ? 'O cliente paga o cartão só à vista.'
              : jurosDepois
                ? `Até ${terms.freeInstallments}x sem juros para o cliente. De ${terms.freeInstallments + 1}x a ${chosen}x ele paga juros de ${pct(terms.interestMonthlyPct)} ao mês, e esse juros fica com você.`
                : `Até ${chosen}x sem juros para o cliente.`}
          </p>
        </>
      )}

      <div className={styles.paySim}>
        <div className={styles.paySimHead}>
          <Calculator size={16} />
          <span>Quanto você recebe</span>
          <span className={styles.paySimInput}>
            <label htmlFor="sim-valor">Venda de R$</label>
            <input
              id="sim-valor"
              inputMode="decimal"
              value={valorTxt}
              onChange={(e) => setValorTxt(e.target.value.replace(/[^\d.,]/g, ''))}
              onFocus={(e) => e.target.select()}
            />
          </span>
        </div>
        {commissionPct > 0 && (
          <p className={styles.hint} style={{ marginTop: 0 }}>
            Comissão do Tá Barato: {pct(commissionPct)} ({brl(storeReceives(valor, 'PIX', fees, commissionPct).commission)})
          </p>
        )}
        {linhas.map((l) => (
          <div key={l.key} className={styles.paySimLine}>
            <span>
              <span className={styles.paySimTitle}>{l.titulo}</span>
              <span className={styles.paySimFee}>Taxa do Asaas {l.taxa}{l.r.fee > 0 ? ` = ${brl(l.r.fee)}` : ''}</span>
            </span>
            <span className={styles.paySimValue}>{brl(l.r.receives)}</span>
          </div>
        ))}
        <p className={styles.paySimFoot}>
          Valores sobre o preço dos produtos, sem frete nem cupom. A taxa do pagamento é do Asaas, que
          processa a venda; o Tá Barato fica só com a comissão. O valor exato de cada pedido aparece na sua Carteira.
        </p>
      </div>

      <button className={styles.saveBtn} onClick={() => save.mutate()} disabled={save.isPending || !store}>
        {saved ? <><Check size={17} /> Salvo!</> : save.isPending ? 'Salvando…' : 'Salvar formas de pagamento'}
      </button>
      {save.isError && (
        <p className={styles.hint} style={{ color: '#DC2626' }}>
          {(save.error as any)?.response?.data?.message ?? 'Não foi possível salvar. Tente de novo.'}
        </p>
      )}
    </div>
  )
}
