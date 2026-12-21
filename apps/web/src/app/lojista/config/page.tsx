'use client'
import { useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, CreditCard, ExternalLink, AlertTriangle, Loader2, Store as StoreIcon, Camera, Copy, Plus, X, Upload, Clock, Images } from 'lucide-react'
import { api } from '@/lib/api'
import { Store, DaySchedule, ScheduleException } from '@/lib/types'
import { formatPhone, onlyDigits, formatMoneyInput, moneyInputToNumber } from '@/lib/masks'
import { Spinner } from '@/components/Spinner'
import styles from './page.module.css'
import { useDialogs } from '@/components/Dialogs'
import { PaymentOptionsCard } from './PaymentOptionsCard'
import { AsaasVerification } from './AsaasVerification'
import { AvisoAsaas } from '@/components/SeloAsaas'
import { TERMOS_LOJISTA_VERSAO } from '@/lib/legal'

interface MpStatus { enabled: boolean; connected: boolean; mpUserId: string | null }
interface AsaasStatus { required: boolean; onboarded: boolean; approved?: boolean }

const DAY_LABELS = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado']
const DEFAULT_HOURS: DaySchedule[] = Array.from({ length: 7 }, () => ({ open: false, from: '08:00', to: '18:00' }))

type Tab = 'loja' | 'horario' | 'fotos' | 'pagamentos'
const TABS: { key: Tab; label: string; Icon: typeof StoreIcon }[] = [
  { key: 'loja', label: 'Loja', Icon: StoreIcon },
  { key: 'horario', label: 'Horário', Icon: Clock },
  { key: 'fotos', label: 'Fotos e docs', Icon: Images },
  { key: 'pagamentos', label: 'Pagamentos', Icon: CreditCard },
]

export default function ConfigPage() {
  const { toast, confirm } = useDialogs()
  const qc = useQueryClient()
  const storeQ = useQuery<Store>({ queryKey: ['store-my'], queryFn: async () => (await api.get('/stores/my')).data })
  const mpQ = useQuery<MpStatus>({ queryKey: ['mp-status'], queryFn: async () => (await api.get('/stores/mp/status')).data })
  // Recebimentos via Asaas (split por subconta) — quando ligado, a loja precisa fazer o onboarding.
  const asaasQ = useQuery<AsaasStatus>({ queryKey: ['asaas-status'], queryFn: async () => (await api.get('/stores/my/asaas/status')).data })

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [phone, setPhone] = useState('')
  const [radius, setRadius] = useState('')
  // Taxa da entrega feita pela própria loja — dígitos crus em centavos (máscara de dinheiro).
  const [ownDeliveryFee, setOwnDeliveryFee] = useState('')
  const [logoUrl, setLogoUrl] = useState('')
  const [uploadingLogo, setUploadingLogo] = useState(false)
  const [logoError, setLogoError] = useState('')
  const [hours, setHours] = useState<DaySchedule[]>(DEFAULT_HOURS)
  const [exceptions, setExceptions] = useState<ScheduleException[]>([])
  const [newException, setNewException] = useState('')
  const [saved, setSaved] = useState(false)
  const [mpMsg, setMpMsg] = useState<'ok' | 'erro' | null>(null)
  const [connecting, setConnecting] = useState(false)
  const logoInputRef = useRef<HTMLInputElement>(null)

  const [photos, setPhotos] = useState<string[]>([])
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const photoInputRef = useRef<HTMLInputElement>(null)

  const [documentUrl, setDocumentUrl] = useState('')
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [docError, setDocError] = useState('')
  const docInputRef = useRef<HTMLInputElement>(null)

  const [maxConcurrentOrders, setMaxConcurrentOrders] = useState('')

  // Onboarding Asaas (recebimentos por subconta/split)
  const [asaasForm, setAsaasForm] = useState({ postalCode: '', addressNumber: '', province: '', incomeValue: '', companyType: 'MEI', address: '' })
  const [cepLoading, setCepLoading] = useState(false)
  const [asaasMsg, setAsaasMsg] = useState<'ok' | 'erro' | null>(null)
  // Mandato eletrônico do BaaS (Termos do Lojista, seção 6) — aceite expresso antes de abrir a conta.
  const [mandato, setMandato] = useState(false)

  const [tab, setTab] = useState<Tab>('loja')

  // Feedback do retorno do callback do Mercado Pago (?mp=ok|erro)
  useEffect(() => {
    const p = new URLSearchParams(window.location.search).get('mp')
    if (p === 'ok' || p === 'erro') {
      setMpMsg(p)
      qc.invalidateQueries({ queryKey: ['mp-status'] })
      window.history.replaceState({}, '', '/lojista/config')
      setTimeout(() => setMpMsg(null), 6000)
    }
  }, [qc])

  // O Mercado Pago abre em aba nova — ao voltar o foco pra essa aba,
  // reconsulta o status pra refletir se a conexão foi concluída lá.
  useEffect(() => {
    function onFocus() { qc.invalidateQueries({ queryKey: ['mp-status'] }) }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [qc])

  async function connectMp() {
    setConnecting(true)
    // Reserva a aba nova já no clique (gesto do usuário), antes do await —
    // senão o navegador pode bloquear a abertura por não considerar o
    // redirect pós-fetch um popup confiável.
    const tab = window.open('', '_blank')
    try {
      const { data } = await api.get<{ url: string }>('/stores/mp/connect')
      if (tab) tab.location.href = data.url
      else window.open(data.url, '_blank')
      setConnecting(false)
    } catch {
      tab?.close()
      setConnecting(false)
      setMpMsg('erro')
    }
  }

  const disconnectMp = useMutation({
    mutationFn: async () => (await api.get('/stores/mp/disconnect')).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mp-status'] }),
  })

  // Autofill do endereço pelo CEP (ViaCEP) — preenche bairro e logradouro.
  async function lookupCep(cep: string) {
    const digits = cep.replace(/\D/g, '')
    if (digits.length !== 8) return
    setCepLoading(true)
    try {
      const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`)
      const via = await res.json()
      if (!via?.erro) {
        setAsaasForm((f) => ({ ...f, province: via.bairro || f.province, address: via.logradouro || f.address }))
      }
    } catch { /* deixa preencher na mão */ } finally { setCepLoading(false) }
  }

  const onboardAsaas = useMutation({
    mutationFn: async () => {
      const income = Math.round(Number(String(asaasForm.incomeValue).replace(/[^\d]/g, '')))
      return (await api.post('/stores/my/asaas/onboard', {
        postalCode: asaasForm.postalCode,
        addressNumber: asaasForm.addressNumber,
        province: asaasForm.province,
        incomeValue: income,
        companyType: asaasForm.companyType,
        address: asaasForm.address || undefined,
        mandateAccepted: mandato,
        termsVersion: TERMOS_LOJISTA_VERSAO,
      })).data
    },
    onSuccess: () => { setAsaasMsg('ok'); qc.invalidateQueries({ queryKey: ['asaas-status'] }); qc.invalidateQueries({ queryKey: ['store-my'] }) },
    onError: () => setAsaasMsg('erro'),
  })

  useEffect(() => {
    const s = storeQ.data
    if (!s) return
    setName(s.name ?? '')
    setDescription(s.description ?? '')
    setPhone(formatPhone(s.phone ?? ''))
    setRadius(s.deliveryRadiusKm != null ? String(s.deliveryRadiusKm) : '')
    setOwnDeliveryFee(s.ownDeliveryFee != null ? String(Math.round(Number(s.ownDeliveryFee) * 100)) : '')
    setLogoUrl(s.logoUrl ?? '')
    setHours(Array.isArray(s.openingHours) && s.openingHours.length === 7 ? s.openingHours : DEFAULT_HOURS)
    setExceptions(Array.isArray(s.scheduleExceptions) ? s.scheduleExceptions : [])
    setPhotos(Array.isArray(s.photos) ? s.photos : [])
    setDocumentUrl(s.documentUrl ?? '')
    setMaxConcurrentOrders(s.maxConcurrentOrders != null ? String(s.maxConcurrentOrders) : '')
  }, [storeQ.data])

  async function handleLogoFile(file: File) {
    setLogoError('')
    setUploadingLogo(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const { data } = await api.post<{ url: string }>('/uploads/image', formData)
      setLogoUrl(data.url)
    } catch {
      setLogoError('Não foi possível enviar a imagem. Use JPEG, PNG ou WEBP de até 10MB.')
    } finally {
      setUploadingLogo(false)
    }
  }

  async function handlePhotoFile(file: File) {
    setPhotoError('')
    setUploadingPhoto(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const { data } = await api.post<{ url: string }>('/uploads/image', formData)
      setPhotos((prev) => [...prev, data.url])
    } catch {
      setPhotoError('Não foi possível enviar a foto. Use JPEG, PNG ou WEBP de até 10MB.')
    } finally {
      setUploadingPhoto(false)
    }
  }
  function removePhoto(url: string) {
    setPhotos((prev) => prev.filter((p) => p !== url))
  }

  async function handleDocFile(file: File) {
    setDocError('')
    setUploadingDoc(true)
    try {
      const formData = new FormData()
      formData.append('file', file)
      const { data } = await api.post<{ url: string }>('/uploads/image', formData)
      setDocumentUrl(data.url)
    } catch {
      setDocError('Não foi possível enviar o documento. Use JPEG, PNG, WEBP ou PDF de até 10MB.')
    } finally {
      setUploadingDoc(false)
    }
  }

  function updateDay(index: number, patch: Partial<DaySchedule>) {
    setHours((prev) => prev.map((d, i) => (i === index ? { ...d, ...patch } : d)))
  }
  function applyToAllDays(index: number) {
    const { from, to } = hours[index]
    setHours((prev) => prev.map((d) => ({ ...d, from, to })))
  }
  // Exceções de data (feriados / dias especiais) — sobrepõem o horário semanal.
  function addException() {
    const date = newException
    if (!date || exceptions.some((e) => e.date === date)) return
    setExceptions((prev) => [...prev, { date, closed: true }].sort((a, b) => a.date.localeCompare(b.date)))
    setNewException('')
  }
  function removeException(date: string) {
    setExceptions((prev) => prev.filter((e) => e.date !== date))
  }
  function toggleExceptionClosed(date: string) {
    setExceptions((prev) => prev.map((e) => (e.date === date ? { ...e, closed: !e.closed } : e)))
  }

  const save = useMutation({
    mutationFn: async () => (await api.patch('/stores/my', {
      name,
      description: description || undefined,
      phone: onlyDigits(phone) || undefined,
      deliveryRadiusKm: radius === '' ? undefined : Number(radius),
      ownDeliveryFee: moneyInputToNumber(ownDeliveryFee),
      logoUrl: logoUrl || undefined,
      openingHours: hours,
      scheduleExceptions: exceptions,
      photos,
      documentUrl: documentUrl || undefined,
      maxConcurrentOrders: maxConcurrentOrders === '' ? null : Number(maxConcurrentOrders),
    })).data,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['store-my'] })
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    },
  })

  if (storeQ.isLoading) return <Spinner />

  const mpNeedsAttention = !!mpQ.data?.enabled && !mpQ.data?.connected
  // Subconta criada mas não aprovada também pede atenção (faltam documentos).
  const asaasNeedsAttention = !!asaasQ.data?.required && !(asaasQ.data?.onboarded && asaasQ.data?.approved)
  const lojaNeedsAttention = !logoUrl || !phone
  const horarioNeedsAttention = hours.every((d) => !d.open)
  const fotosNeedsAttention = !documentUrl
  const TAB_NEEDS_ATTENTION: Record<Tab, boolean> = {
    loja: lojaNeedsAttention,
    horario: horarioNeedsAttention,
    fotos: fotosNeedsAttention,
    pagamentos: mpNeedsAttention || asaasNeedsAttention,
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.headRow}>
        <div>
          <h1 className={styles.title}>Configurações da loja</h1>
          <p className={styles.subtitle} style={{ marginBottom: 0 }}>Dados que aparecem para os clientes</p>
        </div>
        {storeQ.data && (
          <a href={`/store/${storeQ.data.id}`} target="_blank" rel="noopener noreferrer" className={styles.viewStoreBtn}>
            <ExternalLink size={14} /> Ver loja
          </a>
        )}
      </div>

      <div className={styles.tabs}>
        {TABS.map(({ key, label, Icon }) => (
          <button
            key={key}
            type="button"
            className={`${styles.tab} ${tab === key ? styles.tabActive : ''}`}
            onClick={() => setTab(key)}
          >
            <Icon size={15} /> {label}
            {TAB_NEEDS_ATTENTION[key] && <span className={styles.tabWarn} title="Falta preencher algo aqui">!</span>}
          </button>
        ))}
      </div>

      {tab === 'loja' && (
      <div className={styles.card}>
        <label className={styles.label} style={{ marginTop: 0 }}>Foto da loja</label>
        <div className={styles.logoRow}>
          <div className={styles.logoPreview}>
            {logoUrl ? <img src={logoUrl} alt="Logo da loja" /> : <StoreIcon size={26} strokeWidth={1.5} />}
          </div>
          <div>
            <input
              ref={logoInputRef} type="file" accept="image/jpeg,image/png,image/webp"
              style={{ display: 'none' }}
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleLogoFile(f); e.target.value = '' }}
            />
            <button type="button" className={styles.logoBtn} onClick={() => logoInputRef.current?.click()} disabled={uploadingLogo}>
              {uploadingLogo ? <><Loader2 size={15} className={styles.spin} /> Enviando…</> : <><Camera size={15} /> {logoUrl ? 'Trocar foto' : 'Enviar foto'}</>}
            </button>
            <p className={styles.hint}>JPEG, PNG ou WEBP, até 10MB.</p>
            {logoError && <p className={styles.logoErr}>{logoError}</p>}
          </div>
        </div>

        <label className={styles.label}>Nome da loja</label>
        <input className={styles.input} value={name} onChange={e => setName(e.target.value)} />

        <label className={styles.label}>Descrição</label>
        <textarea className={styles.input} rows={3} value={description} onChange={e => setDescription(e.target.value)} placeholder="Conte sobre sua loja…" />

        <label className={styles.label}>Telefone / WhatsApp</label>
        <input className={styles.input} value={phone} onChange={e => setPhone(formatPhone(e.target.value))} placeholder="(69) 99999-9999" />

        <label className={styles.label}>Raio de entrega (km)</label>
        <input className={styles.input} type="number" step="0.5" value={radius} onChange={e => setRadius(e.target.value)} placeholder="Ex.: 8" />
        <p className={styles.hint}>Clientes fora desse raio não verão sua loja.</p>

        <label id="taxa-entrega-propria" className={styles.label}>Taxa da sua entrega própria (R$)</label>
        <input
          className={styles.input} inputMode="numeric"
          value={formatMoneyInput(ownDeliveryFee)}
          onChange={e => { const d = onlyDigits(e.target.value).slice(0, 6); setOwnDeliveryFee(Number(d) > 100000 ? '100000' : d) }}
          placeholder="0,00 = grátis"
        />
        <p className={styles.hint}>Cobrada do cliente nos pedidos com produtos de Entrega feita pela loja. O valor é todo seu.</p>

        <button className={styles.saveBtn} onClick={() => save.mutate()} disabled={save.isPending || !name}>
          {saved ? <><Check size={17} /> Salvo!</> : save.isPending ? 'Salvando…' : 'Salvar alterações'}
        </button>
      </div>
      )}

      {/* Horário de funcionamento — abre/fecha sozinha, sem precisar clicar todo dia */}
      {tab === 'horario' && (
      <div className={styles.card}>
        <div className={styles.mpHead}>
          <span className={styles.mpIcon} style={{ background: '#FFF0EB', color: 'var(--orange)' }}><StoreIcon size={20} /></span>
          <div>
            <div className={styles.mpTitle}>Horário de funcionamento</div>
            <div className={styles.mpSub}>Defina os dias e horários — sua loja abre e fecha sozinha, sem precisar clicar todo dia.</div>
          </div>
        </div>

        <div className={styles.hoursList}>
          {hours.map((day, i) => (
            <div key={i} className={styles.dayRow}>
              <label className={styles.dayToggle}>
                <input type="checkbox" checked={day.open} onChange={(e) => updateDay(i, { open: e.target.checked })} />
                <span className={styles.dayName}>{DAY_LABELS[i]}</span>
              </label>
              {day.open ? (
                <div className={styles.dayTimes}>
                  <input type="time" className={styles.timeInput} value={day.from} onChange={(e) => updateDay(i, { from: e.target.value })} />
                  <span className={styles.dayDash}>às</span>
                  <input type="time" className={styles.timeInput} value={day.to} onChange={(e) => updateDay(i, { to: e.target.value })} />
                  <button type="button" className={styles.copyBtn} onClick={() => applyToAllDays(i)} title="Usar esse horário todos os dias">
                    <Copy size={13} /> Aplicar a todos
                  </button>
                </div>
              ) : (
                <span className={styles.dayClosed}>Fechado</span>
              )}
            </div>
          ))}
        </div>
        <p className={styles.hint}>Fora desses horários sua loja aparece como fechada automaticamente. Você ainda pode pausar manualmente a qualquer momento no Painel.</p>

        {/* Feriados / dias especiais — sobrepõem o horário normal */}
        <label className={styles.label} style={{ marginTop: 20 }}>Feriados / dias especiais</label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          <input
            type="date" value={newException}
            onChange={(e) => setNewException(e.target.value)}
            className={styles.timeInput}
            style={{ flex: 1 }}
          />
          <button type="button" className={styles.saveBtn} style={{ margin: 0, width: 'auto', padding: '0 16px' }} onClick={addException} disabled={!newException}>
            + Adicionar
          </button>
        </div>
        {exceptions.length === 0 ? (
          <p className={styles.hint} style={{ marginTop: 0 }}>Nenhum feriado cadastrado. Adicione datas em que a loja fecha (ou abre) fora do horário normal.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {exceptions.map((ex) => (
              <div key={ex.date} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', border: '1px solid var(--border, #eee)', borderRadius: 10 }}>
                <span style={{ flex: 1, fontWeight: 600 }}>
                  {ex.date.split('-').reverse().join('/')}
                </span>
                <button
                  type="button"
                  onClick={() => toggleExceptionClosed(ex.date)}
                  style={{
                    padding: '4px 10px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', border: '1px solid',
                    borderColor: ex.closed ? '#DC2626' : '#16A34A', color: ex.closed ? '#DC2626' : '#16A34A', background: 'transparent',
                  }}
                >{ex.closed ? 'Fechada' : 'Aberta'}</button>
                <button type="button" onClick={() => removeException(ex.date)} style={{ border: 'none', background: 'transparent', color: 'var(--muted, #999)', cursor: 'pointer' }} title="Remover">✕</button>
              </div>
            ))}
          </div>
        )}

        <button className={styles.saveBtn} onClick={() => save.mutate()} disabled={save.isPending || !name}>
          {saved ? <><Check size={17} /> Salvo!</> : save.isPending ? 'Salvando…' : 'Salvar alterações'}
        </button>
      </div>
      )}

      {/* Fotos, documento da empresa e limite de pedidos */}
      {tab === 'fotos' && (
      <div className={styles.card}>
        <label className={styles.label} style={{ marginTop: 0 }}>Fotos da loja</label>
        <div className={styles.photoGrid}>
          {photos.map((url) => (
            <div key={url} className={styles.photoThumb}>
              <img src={url} alt="Foto da loja" />
              <button type="button" className={styles.photoRemove} onClick={() => removePhoto(url)} title="Remover"><X size={12} /></button>
            </div>
          ))}
          <input
            ref={photoInputRef} type="file" accept="image/jpeg,image/png,image/webp"
            style={{ display: 'none' }}
            onChange={(e) => { const f = e.target.files?.[0]; if (f) handlePhotoFile(f); e.target.value = '' }}
          />
          <button type="button" className={styles.photoAdd} onClick={() => photoInputRef.current?.click()} disabled={uploadingPhoto || photos.length >= 20}>
            {uploadingPhoto ? <Loader2 size={16} className={styles.spin} /> : <Plus size={16} />}
            {uploadingPhoto ? 'Enviando' : 'Adicionar'}
          </button>
        </div>
        <p className={styles.hint}>Aparecem na galeria da sua loja pros clientes. Até 20 fotos.</p>
        {photoError && <p className={styles.logoErr}>{photoError}</p>}

        <label className={styles.label}>Documento da empresa</label>
        <div className={styles.docRow}>
          {documentUrl ? (
            <span className={styles.docStatus}><Check size={15} /> Documento enviado — <a href={documentUrl} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--orange)' }}>ver arquivo</a></span>
          ) : (
            <span className={styles.docMissing}>Nenhum documento enviado</span>
          )}
        </div>
        <input
          ref={docInputRef} type="file" accept="image/jpeg,image/png,image/webp,application/pdf"
          style={{ display: 'none' }}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) handleDocFile(f); e.target.value = '' }}
        />
        <button type="button" className={styles.logoBtn} style={{ marginTop: 10 }} onClick={() => docInputRef.current?.click()} disabled={uploadingDoc}>
          {uploadingDoc ? <><Loader2 size={15} className={styles.spin} /> Enviando…</> : <><Upload size={15} /> {documentUrl ? 'Trocar documento' : 'Enviar documento'}</>}
        </button>
        <p className={styles.hint}>Cartão CNPJ ou CCMEI — JPEG, PNG, WEBP ou PDF, até 10MB.</p>
        {docError && <p className={styles.logoErr}>{docError}</p>}

        <label className={styles.label}>Limite de pedidos simultâneos</label>
        <input
          className={styles.input} type="number" min={0}
          value={maxConcurrentOrders}
          onChange={(e) => setMaxConcurrentOrders(e.target.value)}
          placeholder="vazio = ilimitado"
        />
        <p className={styles.hint}>Novos pedidos ficam bloqueados ao atingir esse limite. Deixe em branco pra não limitar.</p>

        <button className={styles.saveBtn} onClick={() => save.mutate()} disabled={save.isPending || !name}>
          {saved ? <><Check size={17} /> Salvo!</> : save.isPending ? 'Salvando…' : 'Salvar alterações'}
        </button>
      </div>
      )}

      {tab === 'pagamentos' && <PaymentOptionsCard store={storeQ.data} />}

      {/* Pagamentos — Asaas (split por subconta): a parte da loja cai direto na conta dela */}
      {tab === 'pagamentos' && asaasQ.data?.required && (
        <div className={styles.card}>
          <div className={styles.mpHead}>
            <span className={styles.mpIcon}><CreditCard size={20} /></span>
            <div>
              <div className={styles.mpTitle}>Recebimentos (PIX + cartão)</div>
              <div className={styles.mpSub}>Abra a conta de pagamento da sua loja no Asaas e receba sua parte de cada venda direto nela, automático. Depois cadastre sua chave PIX de saque na Carteira.</div>
            </div>
          </div>

          {asaasQ.data.onboarded ? (
            // Subconta criada ≠ aprovada: mostra a verificação (documentos do Asaas).
            <AsaasVerification />
          ) : (
            <>
              {asaasMsg === 'ok' && <div className={styles.mpOkMsg}><Check size={15} /> Recebimentos configurados! Sua parte cai direto na sua conta.</div>}
              {asaasMsg === 'erro' && <div className={styles.mpErrMsg}><AlertTriangle size={15} /> {(onboardAsaas.error as any)?.response?.data?.message ?? 'Não foi possível configurar. Confira os dados.'}</div>}
              <div className={styles.mpWarn}><AlertTriangle size={15} /> Sua loja só recebe pedidos depois de configurar os recebimentos e o Asaas aprovar seus documentos.</div>

              <label className={styles.label}>CEP</label>
              <input
                className={styles.input}
                inputMode="numeric"
                placeholder={cepLoading ? 'Buscando endereço…' : '00000-000'}
                value={asaasForm.postalCode}
                onChange={(e) => {
                  const d = e.target.value.replace(/\D/g, '').slice(0, 8)
                  setAsaasForm((f) => ({ ...f, postalCode: d }))
                  if (d.length === 8) lookupCep(d)
                }}
              />

              <label className={styles.label}>Bairro</label>
              <input className={styles.input} value={asaasForm.province} onChange={(e) => setAsaasForm((f) => ({ ...f, province: e.target.value }))} placeholder="Bairro" />

              <label className={styles.label}>Número do endereço</label>
              <input className={styles.input} inputMode="numeric" value={asaasForm.addressNumber} onChange={(e) => setAsaasForm((f) => ({ ...f, addressNumber: e.target.value.slice(0, 10) }))} placeholder="Nº" />

              <label className={styles.label}>Faturamento mensal estimado (R$)</label>
              <input className={styles.input} inputMode="numeric" value={asaasForm.incomeValue} onChange={(e) => setAsaasForm((f) => ({ ...f, incomeValue: e.target.value.replace(/\D/g, '') }))} placeholder="Ex.: 5000" />

              <label className={styles.label}>Tipo de empresa</label>
              <div className={styles.asaasChips}>
                {[{ v: 'MEI', l: 'MEI' }, { v: 'LIMITED', l: 'LTDA / EIRELI' }, { v: 'INDIVIDUAL', l: 'Autônomo' }].map((t) => (
                  <button
                    type="button"
                    key={t.v}
                    className={`${styles.asaasChip} ${asaasForm.companyType === t.v ? styles.asaasChipActive : ''}`}
                    onClick={() => setAsaasForm((f) => ({ ...f, companyType: t.v }))}
                  >
                    {t.l}
                  </button>
                ))}
              </div>

              <label className={styles.mandato}>
                <input type="checkbox" id="asaas-mandato" checked={mandato} onChange={(e) => setMandato(e.target.checked)} />
                <span>
                  Autorizo o Tá Barato, como mandatário, a abrir e operar a conta de pagamento da minha loja no
                  Asaas via API — consultar saldo e situação, receber minha parte das vendas por split e enviar
                  meus saques só para conta em nome da loja —, conforme a seção 6 dos{' '}
                  <a href="/termos/lojista" target="_blank" rel="noopener">Termos do Lojista</a>, que li e aceito.
                </span>
              </label>

              <button
                className={styles.saveBtn}
                onClick={() => {
                  const income = Number(String(asaasForm.incomeValue).replace(/[^\d]/g, ''))
                  if (!asaasForm.postalCode || !asaasForm.addressNumber || !asaasForm.province || !income) {
                    setAsaasMsg('erro'); return
                  }
                  setAsaasMsg(null); onboardAsaas.mutate()
                }}
                disabled={onboardAsaas.isPending || !mandato}
              >
                {onboardAsaas.isPending ? <><Loader2 size={17} className={styles.spin} /> Abrindo a conta…</> : <><Check size={17} /> Abrir conta de pagamento</>}
              </button>
            </>
          )}
          <div style={{ marginTop: 14 }}>
            <AvisoAsaas
              texto="A conta de pagamento da loja, o recebimento das vendas e os saques são serviços do Asaas, instituição de pagamento autorizada pelo Banco Central."
              suporte
            />
          </div>
        </div>
      )}

      {/* Pagamentos — Mercado Pago (só aparece quando o marketplace está ativo) */}
      {tab === 'pagamentos' && mpQ.data?.enabled && (
        <div className={styles.card}>
          <div className={styles.mpHead}>
            <span className={styles.mpIcon}><CreditCard size={20} /></span>
            <div>
              <div className={styles.mpTitle}>Recebimentos — Mercado Pago</div>
              <div className={styles.mpSub}>Conecte sua conta pra receber o pagamento das vendas direto, automaticamente.</div>
            </div>
          </div>

          {mpMsg === 'ok' && <div className={styles.mpOkMsg}><Check size={15} /> Conta conectada com sucesso!</div>}
          {mpMsg === 'erro' && <div className={styles.mpErrMsg}><AlertTriangle size={15} /> Não foi possível conectar. Tente de novo.</div>}

          {mpQ.data.connected ? (
            <div className={styles.mpConnected}>
              <span className={styles.mpBadgeOk}><Check size={14} /> Conectado</span>
              <button className={styles.mpDisconnect} onClick={async () => { if (await confirm({ title: 'Desconectar o Mercado Pago?', message: 'Sua loja não poderá receber pedidos até reconectar.', confirmText: 'Desconectar', danger: true })) disconnectMp.mutate() }} disabled={disconnectMp.isPending}>
                Desconectar
              </button>
            </div>
          ) : (
            <>
              <div className={styles.mpWarn}><AlertTriangle size={15} /> Sua loja só recebe pedidos após conectar o Mercado Pago.</div>
              <button className={styles.mpConnectBtn} onClick={connectMp} disabled={connecting}>
                {connecting ? <><Loader2 size={17} className={styles.spin} /> Redirecionando…</> : <><ExternalLink size={17} /> Conectar Mercado Pago</>}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
