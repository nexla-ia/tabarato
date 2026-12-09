// Espelho de apps/api/src/payments/card-plan.ts — só para EXIBIR. O valor cobrado
// de verdade é calculado na API com a mesma fórmula.

export interface CardTerms {
  maxInstallments: number
  freeInstallments: number
  interestMonthlyPct: number
  minInstallmentValue: number
}

export const DEFAULT_CARD_TERMS: CardTerms = {
  maxInstallments: 10,
  freeInstallments: 6,
  interestMonthlyPct: 2.99,
  minInstallmentValue: 5,
}

const round2 = (v: number) => Math.round(v * 100) / 100

export function maxInstallmentsFor(total: number, t: CardTerms): number {
  return Math.max(1, Math.min(Math.floor(t.maxInstallments), Math.floor(total / t.minInstallmentValue)))
}

export function installmentPlan(total: number, n: number, t: CardTerms) {
  const i = t.interestMonthlyPct / 100
  if (n <= t.freeInstallments || i <= 0) {
    return { interest: 0, chargedTotal: round2(total), installmentValue: round2(total / n), interestFree: true }
  }
  const installmentValue = round2((total * i) / (1 - Math.pow(1 + i, -n)))
  const chargedTotal = round2(installmentValue * n)
  return { interest: round2(chargedTotal - total), chargedTotal, installmentValue, interestFree: false }
}

/** Taxas do pagamento pagas pela loja (GET /config/pricing → paymentFees). */
export interface PaymentFees {
  cardPct1x: number
  cardPct2to6: number
  cardPct7to12: number
  cardFixed: number
  pix: number
}

export const DEFAULT_PAYMENT_FEES: PaymentFees = { cardPct1x: 2.99, cardPct2to6: 3.49, cardPct7to12: 3.99, cardFixed: 0.49, pix: 0 }

/**
 * Simulação para o lojista: de uma venda de `valor`, quanto sobra depois da
 * comissão da plataforma e da taxa do pagamento (espelha storeShareOf + cardFeeFor
 * da API, sem frete nem cupom). No parcelado com juros o cliente paga a mais e o
 * juros fica com a loja — aqui fica de fora para mostrar o pior caso.
 */
export function storeReceives(
  valor: number,
  meio: 'PIX' | '1x' | '2-6x' | '7-12x',
  fees: PaymentFees,
  commissionPct: number,
) {
  const commission = round2((valor * commissionPct) / 100)
  const pct = meio === '1x' ? fees.cardPct1x : meio === '2-6x' ? fees.cardPct2to6 : meio === '7-12x' ? fees.cardPct7to12 : 0
  const fee = meio === 'PIX' ? round2(fees.pix) : round2((valor * pct) / 100 + fees.cardFixed)
  return { commission, fee, pct, receives: Math.max(0, round2(valor - commission - fee)) }
}
