import { Linking, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import { WebView } from 'react-native-webview'
import { colors } from '../theme/colors'

/**
 * Selo "Serviços financeiros Asaas" — exigência do BaaS (Resolução Conjunta nº 16/2025
 * e Playbook de BaaS do Asaas): toda tela que movimenta ou mostra dinheiro precisa
 * identificar o Asaas como prestador do serviço financeiro.
 *
 * O selo é um SVG servido pelo Asaas (com o id da nossa conta) — eles trocam a arte do
 * lado deles e conferem, pelo Referer, que ele carregou. O <Image> do React Native não
 * desenha SVG, então vai numa WebView mínima (lib que o app já tem — nada de módulo
 * nativo novo). O `baseUrl` faz a requisição sair com Referer do nosso domínio.
 * O toque abre o site do Asaas no navegador, fora do app.
 */
const ID = 'fc539639-d3e1-4f83-b7db-a1680c42b5c0'
const BASE = 'https://baas.asaas.com/selos/Servicos_financeiros_Asaas-Reduzida'

export const SELO_ASAAS = {
  positivo: `${BASE}-Positivo.svg?id=${ID}`,
  preto: `${BASE}-Negativo-Preto.svg?id=${ID}`,
  branco: `${BASE}-Negativo-Branco.svg?id=${ID}`,
} as const

export const ASAAS_SUPORTE = { telefone: '0800 009 0037', email: 'contato@asaas.com.br' } as const

const html = (src: string) => `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>html,body{margin:0;padding:0;background:transparent;overflow:hidden}
img{display:block;width:100%;height:auto}</style></head>
<body><img src="${src}" alt="Serviços financeiros Asaas"></body></html>`

export function SeloAsaas({ variante = 'positivo', largura = 120 }: { variante?: keyof typeof SELO_ASAAS; largura?: number }) {
  const altura = Math.round(largura * 69 / 188)
  return (
    <TouchableOpacity
      onPress={() => Linking.openURL('https://www.asaas.com')}
      activeOpacity={0.8}
      accessibilityRole="link"
      accessibilityLabel="Serviços financeiros Asaas"
      style={{ width: largura, height: altura }}
    >
      <View pointerEvents="none" style={{ width: largura, height: altura }}>
        <WebView
          originWhitelist={['*']}
          source={{ html: html(SELO_ASAAS[variante]), baseUrl: 'https://tabaratoapp.com.br' }}
          style={{ backgroundColor: 'transparent', width: largura, height: altura }}
          scrollEnabled={false}
          bounces={false}
          overScrollMode="never"
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          javaScriptEnabled={false}
          androidLayerType="hardware"
        />
      </View>
    </TouchableOpacity>
  )
}

/** Selo + frase de transparência (+ canais de suporte do Asaas) — rodapé das telas financeiras. */
export function AvisoAsaas({
  texto = 'Pagamentos e contas processados pelo Asaas, instituição de pagamento autorizada pelo Banco Central.',
  suporte = false,
}: { texto?: string; suporte?: boolean }) {
  return (
    <View style={st.box}>
      <SeloAsaas />
      <View style={{ flex: 1, minWidth: 160 }}>
        <Text style={st.text}>{texto}</Text>
        {suporte && (
          <Text style={st.text}>
            Suporte do Asaas:{' '}
            <Text style={st.link} onPress={() => Linking.openURL('tel:08000090037')}>{ASAAS_SUPORTE.telefone}</Text>
            {' · '}
            <Text style={st.link} onPress={() => Linking.openURL(`mailto:${ASAAS_SUPORTE.email}`)}>{ASAAS_SUPORTE.email}</Text>
          </Text>
        )}
      </View>
    </View>
  )
}

const st = StyleSheet.create({
  box: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10,
    padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
  },
  text: { fontSize: 11.5, lineHeight: 16, color: colors.textMuted },
  link: { color: colors.primaryDark, fontWeight: '700', textDecorationLine: 'underline' },
})
