import { useMemo, useState } from 'react'
import { View, Text, StyleSheet, Switch, TextInput, TouchableOpacity } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useQuery } from '@tanstack/react-query'
import { api } from '../api/client'
import { colors } from '../theme/colors'
import { brl } from '../utils/money'
import { CardTerms, DEFAULT_CARD_TERMS, DEFAULT_PAYMENT_FEES, PaymentFees, storeReceives } from '../utils/parcelas'

const pct = (v: number) => `${v.toFixed(2).replace('.', ',')}%`

/**
 * Formas de pagamento da loja (dentro de Configurações da loja).
 *
 * O lojista escolhe se aceita cartão e até quantas vezes o cliente parcela, e vê
 * quanto recebe de cada venda. As taxas e a comissão vêm da API (o admin ajusta
 * quando o contrato com o Asaas muda), nunca escritas aqui.
 */
export function PaymentOptions({
  acceptsCard,
  onAcceptsCard,
  maxInstallments,
  onMaxInstallments,
}: {
  acceptsCard: boolean
  onAcceptsCard: (v: boolean) => void
  /** null = o máximo da plataforma */
  maxInstallments: number | null
  onMaxInstallments: (v: number | null) => void
}) {
  const { data } = useQuery({
    queryKey: ['pricing-config'],
    queryFn: async () => (await api.get('/config/pricing')).data as {
      card?: CardTerms; paymentFees?: PaymentFees; platformCommissionPct?: number
    },
    staleTime: 5 * 60 * 1000,
  })
  const terms = data?.card ?? DEFAULT_CARD_TERMS
  const fees = data?.paymentFees ?? DEFAULT_PAYMENT_FEES
  const commissionPct = Number(data?.platformCommissionPct ?? 0)
  const platformMax = Math.max(1, Math.floor(terms.maxInstallments))
  const chosen = Math.min(platformMax, maxInstallments ?? platformMax)

  const [valorTxt, setValorTxt] = useState('100,00')
  const valor = Number(valorTxt.replace(/\./g, '').replace(',', '.')) || 0

  const linhas = useMemo(() => {
    const out: { key: string; titulo: string; taxa: string; r: ReturnType<typeof storeReceives> }[] = [
      { key: 'pix', titulo: 'PIX', taxa: fees.pix > 0 ? brl(fees.pix) : 'sem taxa', r: storeReceives(valor, 'PIX', fees, commissionPct) },
    ]
    if (acceptsCard) {
      out.push({ key: '1x', titulo: 'Cartão à vista', taxa: `${pct(fees.cardPct1x)} + ${brl(fees.cardFixed)}`, r: storeReceives(valor, '1x', fees, commissionPct) })
      if (chosen >= 2) out.push({ key: '2-6', titulo: `Cartão 2x a ${Math.min(6, chosen)}x`, taxa: `${pct(fees.cardPct2to6)} + ${brl(fees.cardFixed)}`, r: storeReceives(valor, '2-6x', fees, commissionPct) })
      if (chosen >= 7) out.push({ key: '7-12', titulo: `Cartão 7x a ${chosen}x`, taxa: `${pct(fees.cardPct7to12)} + ${brl(fees.cardFixed)}`, r: storeReceives(valor, '7-12x', fees, commissionPct) })
    }
    return out
  }, [valor, fees, commissionPct, acceptsCard, chosen])

  const jurosDepois = terms.freeInstallments < chosen && terms.interestMonthlyPct > 0

  return (
    <View>
      <View style={s.row}>
        <View style={{ flex: 1 }}>
          <Text style={s.rowTitle}>Aceitar cartão de crédito</Text>
          <Text style={s.rowHint}>{acceptsCard ? 'Seus clientes pagam com PIX ou cartão.' : 'Seus clientes pagam só com PIX.'}</Text>
        </View>
        <Switch
          value={acceptsCard}
          onValueChange={onAcceptsCard}
          trackColor={{ false: '#E5DDD8', true: colors.primary + '55' }}
          thumbColor={acceptsCard ? colors.primary : '#C8B8B0'}
        />
      </View>

      {acceptsCard && (
        <>
          <Text style={s.label}>Parcelar em até</Text>
          <View style={s.chips}>
            {Array.from({ length: platformMax }, (_, k) => k + 1).map((n) => {
              const on = chosen === n
              return (
                <TouchableOpacity
                  key={n}
                  style={[s.chip, on && s.chipOn]}
                  onPress={() => onMaxInstallments(n === platformMax ? null : n)}
                  activeOpacity={0.8}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: on }}
                >
                  <Text style={[s.chipText, on && s.chipTextOn]}>{n === 1 ? 'À vista' : `${n}x`}</Text>
                </TouchableOpacity>
              )
            })}
          </View>
          <Text style={s.hint}>
            {chosen === 1
              ? 'O cliente paga o cartão só à vista.'
              : jurosDepois
                ? `Até ${terms.freeInstallments}x sem juros para o cliente. De ${terms.freeInstallments + 1}x a ${chosen}x ele paga juros de ${pct(terms.interestMonthlyPct)} ao mês, e esse juros fica com você.`
                : `Até ${chosen}x sem juros para o cliente.`}
          </Text>
        </>
      )}

      {/* Simulador */}
      <View style={s.sim}>
        <View style={s.simHead}>
          <Ionicons name="calculator-outline" size={16} color={colors.primary} />
          <Text style={s.simTitle}>Quanto você recebe</Text>
        </View>
        <View style={s.simInputRow}>
          <Text style={s.simInputLabel}>Venda de</Text>
          <View style={s.simInputWrap}>
            <Text style={s.simPrefix}>R$</Text>
            <TextInput
              style={s.simInput}
              value={valorTxt}
              onChangeText={(t) => setValorTxt(t.replace(/[^\d.,]/g, ''))}
              keyboardType="numeric"
              selectTextOnFocus
            />
          </View>
        </View>
        {commissionPct > 0 && (
          <Text style={s.simNote}>Comissão do Tá Barato: {pct(commissionPct)} ({brl(storeReceives(valor, 'PIX', fees, commissionPct).commission)})</Text>
        )}
        {linhas.map((l) => (
          <View key={l.key} style={s.simLine}>
            <View style={{ flex: 1 }}>
              <Text style={s.simLineTitle}>{l.titulo}</Text>
              <Text style={s.simLineFee}>Taxa do Asaas {l.taxa}{l.r.fee > 0 ? ` = ${brl(l.r.fee)}` : ''}</Text>
            </View>
            <Text style={s.simLineValue}>{brl(l.r.receives)}</Text>
          </View>
        ))}
        <Text style={s.simFoot}>
          Valores sobre o preço dos produtos, sem frete nem cupom. A taxa do pagamento é do Asaas, que processa a venda; o Tá Barato fica só com a comissão. O valor exato de cada pedido aparece na sua Carteira.
        </Text>
      </View>
    </View>
  )
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 6 },
  rowTitle: { fontSize: 15, fontWeight: '700', color: colors.text },
  rowHint: { fontSize: 12, color: '#8A7468', marginTop: 2 },
  label: { fontSize: 12, fontWeight: '700', color: '#8A7468', marginTop: 14, marginBottom: 8, letterSpacing: 0.3 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1.5,
    borderColor: '#E8DDD6', backgroundColor: '#fff', minWidth: 48, alignItems: 'center',
  },
  chipOn: { borderColor: colors.primary, backgroundColor: colors.primary },
  chipText: { fontSize: 13, fontWeight: '700', color: '#5C4538' },
  chipTextOn: { color: '#fff' },
  hint: { fontSize: 12, color: '#8A7468', marginTop: 10, lineHeight: 17 },
  sim: { marginTop: 16, backgroundColor: '#FFF6EF', borderRadius: 14, padding: 14 },
  simHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  simTitle: { fontSize: 14, fontWeight: '800', color: '#3D2A20' },
  simInputRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  simInputLabel: { fontSize: 13, color: '#5C4538', fontWeight: '600' },
  simInputWrap: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: '#fff', borderRadius: 10,
    borderWidth: 1.5, borderColor: '#F0DDD0', paddingHorizontal: 10, minWidth: 130,
  },
  simPrefix: { fontSize: 14, color: '#8A7468', fontWeight: '700', marginRight: 4 },
  simInput: { flex: 1, fontSize: 16, fontWeight: '800', color: '#1A0F0A', paddingVertical: 8, textAlign: 'right' },
  simNote: { fontSize: 12, color: '#8A7468', marginBottom: 4 },
  simLine: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 10,
    borderTopWidth: 1, borderTopColor: '#F3E4D9',
  },
  simLineTitle: { fontSize: 14, fontWeight: '700', color: '#3D2A20' },
  simLineFee: { fontSize: 12, color: '#8A7468', marginTop: 2 },
  simLineValue: { fontSize: 16, fontWeight: '800', color: '#16A34A', fontVariant: ['tabular-nums'] },
  simFoot: { fontSize: 11, color: '#A08878', marginTop: 8, lineHeight: 15 },
})
