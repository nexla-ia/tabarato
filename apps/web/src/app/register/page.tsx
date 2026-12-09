'use client'
import { useState, useEffect, Suspense, FormEvent } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import Image from 'next/image'
import { ArrowLeft, ShoppingBag, Store, ArrowRight, Eye, EyeOff } from 'lucide-react'
import { api } from '@/lib/api'
import { useAuth } from '@/hooks/useAuth'
import { formatPhone, onlyDigits } from '@/lib/masks'
import { AuthBrandPanel } from '@/components/AuthBrandPanel'
import { BibleOfferModal } from '@/components/BibleOfferModal'
import { TERMOS_VERSAO } from '@/lib/legal'
import styles from '../login/page.module.css'

export default function RegisterPage() {
  return (
    <Suspense fallback={null}>
      <RegisterForm />
    </Suspense>
  )
}

function RegisterForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { login } = useAuth()
  const [name, setName]         = useState('')
  const [email, setEmail]       = useState('')
  const [password, setPassword] = useState('')
  const [showPass, setShowPass] = useState(false)
  const [phone, setPhone]       = useState('')
  const [referralCode, setReferralCode] = useState('')
  const [acceptedTerms, setAcceptedTerms] = useState(false)
  const [error, setError]       = useState('')
  const [loading, setLoading]   = useState(false)
  // Oferta da Bíblia de cortesia: aparece com a conta já criada, antes de entrar.
  const [bibleOpen, setBibleOpen]     = useState(false)
  const [bibleSaving, setBibleSaving] = useState(false)

  useEffect(() => {
    const ref = searchParams.get('ref')
    if (ref) setReferralCode(ref.toUpperCase())
  }, [searchParams])

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!acceptedTerms) { setError('Para criar a conta, aceite os Termos de Uso e a Política de Privacidade.'); return }
    setError(''); setLoading(true)
    try {
      const { data } = await api.post('/auth/register', {
        name, email, password, phone: onlyDigits(phone) || undefined, role: 'CONSUMER',
        referralCode: referralCode.trim() || undefined,
        acceptedTerms: true, termsVersion: TERMOS_VERSAO,
      })
      login(data.accessToken, data.user)
      setBibleOpen(true)
    } catch (err: any) {
      setError(err.response?.data?.message ?? 'Erro ao criar conta')
    } finally {
      setLoading(false)
    }
  }

  /**
   * Resposta da cortesia. Entrar no site não pode depender disso: se a chamada
   * falhar, segue mesmo assim — a oferta reaparece depois, que é bem menos
   * grave do que prender a pessoa num modal logo após criar a conta.
   */
  async function answerBible(accepted: boolean) {
    setBibleSaving(true)
    try {
      await api.post('/users/me/bible-offer', { accepted })
    } catch {
      // silencioso de propósito — ver comentário acima
    } finally {
      setBibleSaving(false)
      setBibleOpen(false)
      router.push('/')
    }
  }

  return (
    <div className={styles.page}>
      <BibleOfferModal open={bibleOpen} saving={bibleSaving} onAnswer={answerBible} />
      <AuthBrandPanel />
      <div className={styles.formPanel}>
      <div className={styles.card}>
        <Link href="/" className={styles.backLink}><ArrowLeft size={16} /> Voltar ao início</Link>
        <div className={styles.logoWrap}>
          <Link href="/" className={styles.logoLink}>
            <Image src="/logo-slogan.png" alt="Tá Barato — Entrega na sua casa" width={180} height={121} style={{ objectFit: 'contain' }} priority />
          </Link>
        </div>
        <h1 className={styles.title}>Criar conta grátis</h1>
        <p className={styles.sub}>Como você quer usar o Tá Barato?</p>

        {/* Escolha do tipo de conta */}
        <div className={styles.roleTabs}>
          <div className={`${styles.roleTab} ${styles.roleTabActive}`}>
            <span className={styles.roleIcon}><ShoppingBag size={20} /></span>
            <span className={styles.roleName}>Sou cliente</span>
            <span className={styles.roleDesc}>Pedir comida e produtos</span>
          </div>
          <button
            type="button"
            className={styles.roleTab}
            onClick={() => router.push('/cadastro-loja')}
          >
            <span className={styles.roleIcon}><Store size={20} /></span>
            <span className={styles.roleName}>Sou lojista</span>
            <span className={styles.roleDesc}>Vender no Tá Barato</span>
            <span className={styles.roleGo}>Cadastrar loja <ArrowRight size={13} /></span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className={styles.form}>
          <label className={styles.label}>Nome</label>
          <input className={styles.input} type="text" required value={name} onChange={e => setName(e.target.value)} placeholder="Seu nome completo" />

          <label className={styles.label}>E-mail</label>
          <input className={styles.input} type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="seu@email.com" />

          <label className={styles.label}>Telefone (opcional)</label>
          <input className={styles.input} type="tel" value={phone} onChange={e => setPhone(formatPhone(e.target.value))} placeholder="(69) 99999-9999" />

          <label className={styles.label}>Código de indicação (opcional)</label>
          <input
            className={styles.input} type="text" value={referralCode}
            onChange={e => setReferralCode(e.target.value.toUpperCase())}
            placeholder="Ex: A1B2C3D4" maxLength={20}
          />

          <label className={styles.label}>Senha</label>
          <div className={styles.passField}>
            <input
              className={styles.input} type={showPass ? 'text' : 'password'} required
              value={password} onChange={e => setPassword(e.target.value)} placeholder="Mínimo 6 caracteres"
            />
            <button type="button" className={styles.eye} onClick={() => setShowPass(v => !v)}>
              {showPass ? <EyeOff size={17} /> : <Eye size={17} />}
            </button>
          </div>

          <label className={styles.legalNote} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', textAlign: 'left', cursor: 'pointer', marginTop: 16 }}>
            <input
              id="accept-terms"
              type="checkbox"
              checked={acceptedTerms}
              onChange={e => setAcceptedTerms(e.target.checked)}
              style={{ width: 18, height: 18, marginTop: 1, flexShrink: 0, accentColor: 'var(--orange, #FF5500)' }}
            />
            <span>
              Li e aceito os{' '}
              <Link href="/termos" target="_blank">Termos de Uso</Link> e a{' '}
              <Link href="/privacidade" target="_blank">Política de Privacidade</Link>.
            </span>
          </label>

          {error && <div className={styles.error}>{error}</div>}

          <button className={styles.btn} type="submit" disabled={loading}>
            {loading ? 'Criando conta...' : 'Criar conta de cliente'}
          </button>
        </form>

        <p className={styles.footer}>
          Já tem conta?{' '}
          <Link href="/login" className={styles.link}>Entrar</Link>
        </p>
      </div>
      </div>
    </div>
  )
}
