'use client'
import { useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Clock, ExternalLink, FileUp, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react'
import { api } from '@/lib/api'
import styles from './page.module.css'

type Situacao = 'PENDING' | 'AWAITING_APPROVAL' | 'APPROVED' | 'REJECTED' | null

interface Documento {
  id: string
  type: string
  status: 'NOT_SENT' | 'PENDING' | 'APPROVED' | 'REJECTED'
  title: string
  description: string | null
  responsible: string | null
  onboardingUrl: string | null
  canUpload: boolean
}

interface Verificacao {
  status: { commercialInfo: Situacao; bankAccountInfo: Situacao; documentation: Situacao; general: Situacao } | null
  approved: boolean
  rejectReasons: string | null
  documentosIndisponiveis: boolean
  documents: Documento[]
}

/** Orientação curta por tipo: o Asaas aceita UM arquivo por documento. */
function dica(type: string): string | null {
  if (type === 'IDENTIFICATION') return 'RG ou CNH. Frente e verso no mesmo arquivo: uma foto com os dois lados juntos, ou um PDF.'
  if (type === 'IDENTIFICATION_SELFIE') return 'Foto do seu rosto, de frente, em lugar claro e sem óculos escuros ou boné.'
  return null
}

const ETAPAS = [
  { key: 'commercialInfo', label: 'Dados da empresa' },
  { key: 'documentation', label: 'Documentos' },
  { key: 'bankAccountInfo', label: 'Conta bancária' },
] as const

const SITUACAO: Record<string, { texto: string; cls: string }> = {
  APPROVED: { texto: 'Aprovado', cls: styles.vOk },
  AWAITING_APPROVAL: { texto: 'Em análise', cls: styles.vInfo },
  PENDING: { texto: 'Pendente', cls: styles.vWarn },
  REJECTED: { texto: 'Recusado', cls: styles.vBad },
}

const DOC_STATUS: Record<Documento['status'], { texto: string; cls: string }> = {
  NOT_SENT: { texto: 'Falta enviar', cls: styles.vWarn },
  PENDING: { texto: 'Em análise', cls: styles.vInfo },
  APPROVED: { texto: 'Aprovado', cls: styles.vOk },
  REJECTED: { texto: 'Recusado, envie de novo', cls: styles.vBad },
}

/**
 * Verificação da conta de recebimento (subconta Asaas). Espelha o componente do app:
 * documento com link do Asaas (selfie) abre a página deles; o resto é enviado daqui e
 * a API repassa ao Asaas sem guardar o arquivo.
 */
export function AsaasVerification() {
  const qc = useQueryClient()
  const [enviando, setEnviando] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const inputs = useRef<Record<string, HTMLInputElement | null>>({})

  const q = useQuery<Verificacao>({
    queryKey: ['asaas-verification'],
    queryFn: async () => (await api.get('/stores/my/asaas/verification')).data,
    staleTime: 30_000,
  })

  async function enviar(doc: Documento, file: File) {
    setEnviando(doc.id)
    setMsg(null)
    try {
      const form = new FormData()
      form.append('file', file)
      await api.post(`/stores/my/asaas/documents/${encodeURIComponent(doc.id)}`, form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      setMsg({ ok: true, text: 'Documento enviado! O Asaas analisa em até 48 h.' })
      qc.invalidateQueries({ queryKey: ['asaas-verification'] })
    } catch (e: any) {
      const m = e?.response?.data?.message
      setMsg({ ok: false, text: (Array.isArray(m) ? m.join(', ') : m) ?? 'Não foi possível enviar o documento.' })
    } finally {
      setEnviando(null)
    }
  }

  if (q.isLoading) return <div className={styles.vLoading}><Loader2 size={18} className={styles.spin} /> Consultando sua conta…</div>
  if (q.isError || !q.data) {
    return (
      <button type="button" className={styles.vRefresh} onClick={() => q.refetch()}>
        <RefreshCw size={14} /> Não deu para consultar sua conta agora. Tentar de novo
      </button>
    )
  }

  const v = q.data
  const geral = v.status?.general ?? 'PENDING'

  if (v.approved) {
    return (
      <div className={`${styles.vBanner} ${styles.vBannerOk}`}>
        <ShieldCheck size={20} />
        <span>Conta aprovada. Sua loja recebe pedidos e sua parte de cada venda cai direto na sua conta.</span>
      </div>
    )
  }

  const pendentes = v.documents.filter((d) => d.status !== 'APPROVED')
  const BannerIcon = geral === 'REJECTED' ? XCircle : geral === 'AWAITING_APPROVAL' ? Clock : AlertTriangle

  return (
    <div>
      <div className={`${styles.vBanner} ${geral === 'REJECTED' ? styles.vBannerBad : geral === 'AWAITING_APPROVAL' ? styles.vBannerInfo : styles.vBannerWarn}`}>
        <BannerIcon size={20} />
        <div>
          <strong>
            {geral === 'REJECTED' ? 'O Asaas recusou o cadastro' : geral === 'AWAITING_APPROVAL' ? 'Em análise pelo Asaas' : 'Verifique sua conta de recebimento'}
          </strong>
          <p>
            {geral === 'AWAITING_APPROVAL'
              ? 'Sua loja começa a receber pedidos assim que o Asaas aprovar (até 48 h). Avisamos você.'
              : 'Sua loja só recebe pedidos depois que o Asaas aprovar sua conta. Envie os documentos abaixo; a selfie costuma ser aprovada em minutos.'}
          </p>
          {v.rejectReasons && <p className={styles.vMotivo}>Motivo: {v.rejectReasons}</p>}
        </div>
      </div>

      {v.status && (
        <ul className={styles.vEtapas}>
          {ETAPAS.map((e) => {
            const s = SITUACAO[v.status?.[e.key] ?? 'PENDING'] ?? SITUACAO.PENDING
            return (
              <li key={e.key}>
                <span>{e.label}</span>
                <span className={`${styles.vChip} ${s.cls}`}>{s.texto}</span>
              </li>
            )
          })}
        </ul>
      )}

      {msg && <div className={msg.ok ? styles.mpOkMsg : styles.mpErrMsg}>{msg.ok ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />} {msg.text}</div>}

      {v.documentosIndisponiveis ? (
        <p className={styles.hint}>Para concluir, abra o e-mail que o Asaas enviou para o e-mail da loja e siga o cadastro por lá.</p>
      ) : pendentes.length === 0 ? (
        geral !== 'AWAITING_APPROVAL' && <p className={styles.hint}>Nenhum documento pendente agora. Se algo for pedido, aparece aqui.</p>
      ) : (
        pendentes.map((d) => {
          const st = DOC_STATUS[d.status] ?? DOC_STATUS.NOT_SENT
          const ocupado = enviando === d.id
          return (
            <div key={d.id} className={styles.vDoc}>
              <div className={styles.vDocHead}>
                <strong>{d.title}</strong>
                <span className={`${styles.vChip} ${st.cls}`}>{st.texto}</span>
              </div>
              {d.responsible && <p className={styles.vDocSub}>De: {d.responsible}</p>}
              {d.description && <p className={styles.vDocSub}>{d.description}</p>}
              {dica(d.type) && <p className={styles.vDocSub}>{dica(d.type)}</p>}
              {d.status !== 'PENDING' && (d.onboardingUrl ? (
                <>
                  <a className={styles.vBtn} href={d.onboardingUrl} target="_blank" rel="noopener noreferrer">
                    <ExternalLink size={15} /> Fazer verificação
                  </a>
                  <p className={styles.vDocSub}>Abre a página segura do Asaas (pode pedir uma selfie).</p>
                </>
              ) : d.canUpload ? (
                <>
                  <input
                    ref={(el) => { inputs.current[d.id] = el }}
                    id={`doc-${d.id}`}
                    type="file"
                    accept={d.type === 'IDENTIFICATION_SELFIE' ? 'image/jpeg,image/png' : 'image/jpeg,image/png,application/pdf'}
                    // No celular, a selfie abre direto a câmera frontal.
                    {...(d.type === 'IDENTIFICATION_SELFIE' ? { capture: 'user' as const } : {})}
                    hidden
                    onChange={(e) => {
                      const f = e.target.files?.[0]
                      e.target.value = ''
                      if (f) enviar(d, f)
                    }}
                  />
                  <button type="button" className={styles.vBtn} disabled={ocupado} onClick={() => inputs.current[d.id]?.click()}>
                    {ocupado ? <><Loader2 size={15} className={styles.spin} /> Enviando…</> : <><FileUp size={15} /> Enviar documento (foto ou PDF)</>}
                  </button>
                </>
              ) : null)}
            </div>
          )
        })
      )}

      <button type="button" className={styles.vRefresh} onClick={() => q.refetch()} disabled={q.isFetching}>
        <RefreshCw size={14} /> {q.isFetching ? 'Atualizando…' : 'Atualizar situação'}
      </button>
    </div>
  )
}
