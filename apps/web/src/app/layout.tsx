import type { Metadata } from 'next'
import localFont from 'next/font/local'
import './globals.css'
import { Providers } from './providers'

// Fontes guardadas no repositório (variáveis, subset latin): o build não depende do
// Google Fonts, que já derrubou o deploy duas vezes. Origem: @fontsource-variable.
const dmSans = localFont({
  src: './fonts/dm-sans-latin-wght-normal.woff2',
  weight: '100 1000',
  variable: '--font-dm-sans',
  display: 'swap',
})

const display = localFont({
  src: './fonts/bricolage-grotesque-latin-wght-normal.woff2',
  weight: '200 800',
  variable: '--font-display',
  display: 'swap',
})

export const metadata: Metadata = {
  title: 'Tá Barato — Entrega na sua casa',
  description: 'Marketplace local com entrega rápida em Vilhena-RO',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt-BR" className={`${dmSans.variable} ${display.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
