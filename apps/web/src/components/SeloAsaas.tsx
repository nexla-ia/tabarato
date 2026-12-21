/* eslint-disable @next/next/no-img-element */
/**
 * Selo "Serviços financeiros Asaas" — exigência do BaaS (Resolução Conjunta nº 16/2025
 * e Playbook de BaaS do Asaas): toda tela que movimenta ou mostra dinheiro precisa
 * identificar o Asaas como prestador do serviço financeiro.
 *
 * Regras do playbook que este componente cumpre:
 * - a imagem vem SEMPRE da URL do Asaas (com o id da nossa conta) — eles atualizam a
 *   arte do lado deles e conferem, pelo Referer, que o selo carregou. Por isso <img>
 *   comum (não next/image, que faria proxy) e nada de referrerPolicy="no-referrer";
 * - o selo é um link para o site do Asaas, em nova aba, com rel="noopener noreferrer".
 */
const ID = 'fc539639-d3e1-4f83-b7db-a1680c42b5c0'
const BASE = 'https://baas.asaas.com/selos/Servicos_financeiros_Asaas-Reduzida'

export const SELO_ASAAS = {
  positivo: `${BASE}-Positivo.svg?id=${ID}`,
  preto: `${BASE}-Negativo-Preto.svg?id=${ID}`,
  branco: `${BASE}-Negativo-Branco.svg?id=${ID}`,
} as const

export const ASAAS_SUPORTE = {
  telefone: '0800 009 0037',
  email: 'contato@asaas.com.br',
} as const

export function SeloAsaas({
  variante = 'positivo',
  largura = 132,
}: {
  variante?: keyof typeof SELO_ASAAS
  largura?: number
}) {
  return (
    <a
      href="https://www.asaas.com"
      target="_blank"
      rel="noopener noreferrer"
      title="Serviços financeiros prestados pelo Asaas"
      style={{ display: 'inline-flex', lineHeight: 0, flexShrink: 0 }}
    >
      <img
        src={SELO_ASAAS[variante]}
        alt="Serviços financeiros Asaas"
        width={largura}
        height={Math.round(largura * 69 / 188)}
        style={{ display: 'inline-block', height: 'auto' }}
      />
    </a>
  )
}

/**
 * Selo + a frase de transparência + os canais de suporte do Asaas. Vai no rodapé das
 * telas financeiras (checkout, carteira, recebimentos).
 */
export function AvisoAsaas({
  texto = 'Pagamentos e contas processados pelo Asaas, instituição de pagamento autorizada pelo Banco Central.',
  suporte = false,
}: {
  texto?: string
  suporte?: boolean
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
        padding: '10px 12px',
        borderRadius: 12,
        border: '1px solid var(--border, #F0E8E0)',
        background: 'var(--card, #FFFFFF)',
      }}
    >
      <SeloAsaas />
      <p style={{ margin: 0, flex: '1 1 200px', fontSize: 12, lineHeight: 1.45, color: 'var(--muted, #7A5C4A)' }}>
        {texto}
        {suporte && (
          <>
            {' '}Suporte do Asaas: {ASAAS_SUPORTE.telefone} ·{' '}
            <a href={`mailto:${ASAAS_SUPORTE.email}`} style={{ color: 'inherit', textDecoration: 'underline' }}>
              {ASAAS_SUPORTE.email}
            </a>
          </>
        )}
      </p>
    </div>
  )
}
