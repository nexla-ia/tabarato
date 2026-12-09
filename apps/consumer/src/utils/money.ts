/**
 * Dinheiro no padrão brasileiro: "R$ 1.234,90".
 * Feito à mão (sem Intl) porque o Hermes do Android nem sempre traz os dados de
 * locale do pt-BR — com toFixed(2) direto o app mostrava "R$ 24.90".
 */
export function brl(valor: number | string | null | undefined): string {
  const n = Number(valor ?? 0)
  const seguro = Number.isFinite(n) ? n : 0
  const [inteiro, centavos] = Math.abs(seguro).toFixed(2).split('.')
  const milhar = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  return `${seguro < 0 ? '-' : ''}R$ ${milhar},${centavos}`
}
