import { useState } from 'react'
import { View, Text, StyleSheet, TouchableOpacity, ActivityIndicator, Linking, Alert } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as ImagePicker from 'expo-image-picker'
import * as DocumentPicker from 'expo-document-picker'
import { api } from '../api/client'
import { uploadAsaasDocument } from '../api/upload'
import { colors } from '../theme/colors'
import { useToast } from './Toast'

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

const ETAPAS: { key: 'commercialInfo' | 'documentation' | 'bankAccountInfo'; label: string }[] = [
  { key: 'commercialInfo', label: 'Dados da empresa' },
  { key: 'documentation', label: 'Documentos' },
  { key: 'bankAccountInfo', label: 'Conta bancária' },
]

const SITUACAO: Record<string, { texto: string; cor: string; fundo: string; icone: keyof typeof Ionicons.glyphMap }> = {
  APPROVED: { texto: 'Aprovado', cor: '#047857', fundo: '#D1FAE5', icone: 'checkmark-circle' },
  AWAITING_APPROVAL: { texto: 'Em análise', cor: '#1D4ED8', fundo: '#DBEAFE', icone: 'time' },
  PENDING: { texto: 'Pendente', cor: '#B45309', fundo: '#FEF3C7', icone: 'alert-circle' },
  REJECTED: { texto: 'Recusado', cor: '#B91C1C', fundo: '#FEE2E2', icone: 'close-circle' },
}

const DOC_STATUS: Record<Documento['status'], { texto: string; cor: string; fundo: string }> = {
  NOT_SENT: { texto: 'Falta enviar', cor: '#B45309', fundo: '#FEF3C7' },
  PENDING: { texto: 'Em análise', cor: '#1D4ED8', fundo: '#DBEAFE' },
  APPROVED: { texto: 'Aprovado', cor: '#047857', fundo: '#D1FAE5' },
  REJECTED: { texto: 'Recusado, envie de novo', cor: '#B91C1C', fundo: '#FEE2E2' },
}

function Chip({ s }: { s: { texto: string; cor: string; fundo: string } }) {
  return (
    <View style={[st.chip, { backgroundColor: s.fundo }]}>
      <Text style={[st.chipText, { color: s.cor }]}>{s.texto}</Text>
    </View>
  )
}

/**
 * Verificação da conta de recebimento (subconta Asaas). Enquanto não aprovada, as
 * vendas continuam entrando na Carteira do app; aprovada, a parte da loja cai direto
 * na conta dela. Documento com link do Asaas (selfie) abre a página deles; o resto o
 * lojista envia daqui, e a API repassa ao Asaas sem guardar o arquivo.
 */
export function AsaasVerification() {
  const { show: toast } = useToast()
  const qc = useQueryClient()
  const [enviando, setEnviando] = useState<string | null>(null)

  const q = useQuery({
    queryKey: ['asaas-verification'],
    queryFn: async () => (await api.get('/stores/my/asaas/verification', { timeout: 30_000 })).data as Verificacao,
    staleTime: 30_000,
  })

  async function enviar(doc: Documento, origem: 'camera' | 'arquivo') {
    try {
      let uri: string | null = null
      let pdf = false
      let name: string | undefined
      if (origem === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync()
        if (!perm.granted) { toast('Permita o uso da câmera nas configurações.', 'error'); return }
        // Selfie abre a câmera frontal.
        const r = await ImagePicker.launchCameraAsync({
          quality: 0.9,
          cameraType: doc.type === 'IDENTIFICATION_SELFIE' ? ImagePicker.CameraType.front : ImagePicker.CameraType.back,
        })
        if (r.canceled || !r.assets?.[0]?.uri) return
        uri = r.assets[0].uri
      } else {
        const r = await DocumentPicker.getDocumentAsync({ type: ['image/*', 'application/pdf'], copyToCacheDirectory: true })
        if (r.canceled || !r.assets?.[0]?.uri) return
        const a = r.assets[0]
        uri = a.uri
        name = a.name
        pdf = (a.mimeType ?? '').includes('pdf') || /\.pdf$/i.test(a.name ?? '')
      }
      setEnviando(doc.id)
      await uploadAsaasDocument(doc.id, uri, { pdf, name })
      toast('Documento enviado! O Asaas analisa em até 48 h.', 'success')
      qc.invalidateQueries({ queryKey: ['asaas-verification'] })
    } catch (e: any) {
      toast(e?.message ?? 'Não foi possível enviar o documento.', 'error')
    } finally {
      setEnviando(null)
    }
  }

  function escolherOrigem(doc: Documento) {
    Alert.alert(doc.title, 'Como você quer enviar?', [
      { text: doc.type === 'IDENTIFICATION_SELFIE' ? 'Tirar selfie' : 'Tirar foto', onPress: () => enviar(doc, 'camera') },
      { text: 'Escolher arquivo', onPress: () => enviar(doc, 'arquivo') },
      { text: 'Cancelar', style: 'cancel' },
    ])
  }

  if (q.isLoading) {
    return <View style={st.loading}><ActivityIndicator color={colors.primary} /></View>
  }
  if (q.isError || !q.data) {
    return (
      <TouchableOpacity style={st.retry} onPress={() => q.refetch()}>
        <Ionicons name="refresh" size={15} color={colors.primary} />
        <Text style={st.retryText}>Não deu para consultar sua conta agora. Tocar para tentar de novo.</Text>
      </TouchableOpacity>
    )
  }

  const v = q.data
  const geral = v.status?.general ?? 'PENDING'

  if (v.approved) {
    return (
      <View style={[st.banner, { backgroundColor: '#ECFDF5', borderColor: '#A7F3D0' }]}>
        <Ionicons name="shield-checkmark" size={20} color="#047857" />
        <Text style={[st.bannerText, { color: '#065F46' }]}>Conta aprovada. Sua loja recebe pedidos e sua parte de cada venda cai direto na sua conta.</Text>
      </View>
    )
  }

  const pendentes = v.documents.filter((d) => d.status !== 'APPROVED')

  return (
    <View>
      <View style={[st.banner, geral === 'REJECTED'
        ? { backgroundColor: '#FEF2F2', borderColor: '#FECACA' }
        : geral === 'AWAITING_APPROVAL'
          ? { backgroundColor: '#EFF6FF', borderColor: '#BFDBFE' }
          : { backgroundColor: '#FFFBEB', borderColor: '#FDE68A' }]}
      >
        <Ionicons
          name={geral === 'REJECTED' ? 'close-circle' : geral === 'AWAITING_APPROVAL' ? 'time' : 'document-text'}
          size={20}
          color={geral === 'REJECTED' ? '#B91C1C' : geral === 'AWAITING_APPROVAL' ? '#1D4ED8' : '#B45309'}
        />
        <View style={{ flex: 1 }}>
          <Text style={st.bannerTitle}>
            {geral === 'REJECTED' ? 'O Asaas recusou o cadastro' : geral === 'AWAITING_APPROVAL' ? 'Em análise pelo Asaas' : 'Verifique sua conta de recebimento'}
          </Text>
          <Text style={st.bannerText}>
            {geral === 'AWAITING_APPROVAL'
              ? 'Sua loja começa a receber pedidos assim que o Asaas aprovar (até 48 h). Avisamos você.'
              : 'Sua loja só recebe pedidos depois que o Asaas aprovar sua conta. Envie os documentos abaixo; a selfie costuma ser aprovada em minutos.'}
          </Text>
          {!!v.rejectReasons && <Text style={st.motivo}>Motivo: {v.rejectReasons}</Text>}
        </View>
      </View>

      {v.status && (
        <View style={st.etapas}>
          {ETAPAS.map((e) => {
            const s = SITUACAO[v.status?.[e.key] ?? 'PENDING'] ?? SITUACAO.PENDING
            return (
              <View key={e.key} style={st.etapa}>
                <Ionicons name={s.icone} size={16} color={s.cor} />
                <Text style={st.etapaLabel}>{e.label}</Text>
                <Chip s={s} />
              </View>
            )
          })}
        </View>
      )}

      {v.documentosIndisponiveis ? (
        <Text style={st.hint}>
          Para concluir, abra o e-mail que o Asaas enviou para o e-mail da loja e siga o cadastro por lá.
        </Text>
      ) : pendentes.length === 0 ? (
        geral !== 'AWAITING_APPROVAL' && (
          <Text style={st.hint}>Nenhum documento pendente agora. Se algo for pedido, aparece aqui.</Text>
        )
      ) : (
        pendentes.map((d) => {
          const ocupado = enviando === d.id
          return (
            <View key={d.id} style={st.doc}>
              <View style={st.docHead}>
                <Text style={st.docTitle}>{d.title}</Text>
                <Chip s={DOC_STATUS[d.status] ?? DOC_STATUS.NOT_SENT} />
              </View>
              {!!d.responsible && <Text style={st.docSub}>De: {d.responsible}</Text>}
              {!!d.description && <Text style={st.docSub}>{d.description}</Text>}
              {!!dica(d.type) && <Text style={st.docSub}>{dica(d.type)}</Text>}
              {d.status !== 'PENDING' && (d.onboardingUrl ? (
                <TouchableOpacity style={st.btn} onPress={() => Linking.openURL(d.onboardingUrl!)} activeOpacity={0.85}>
                  <Ionicons name="scan-outline" size={16} color="#fff" />
                  <Text style={st.btnText}>Fazer verificação</Text>
                </TouchableOpacity>
              ) : d.canUpload ? (
                <TouchableOpacity style={[st.btn, ocupado && { opacity: 0.6 }]} onPress={() => escolherOrigem(d)} disabled={ocupado} activeOpacity={0.85}>
                  {ocupado ? <ActivityIndicator size="small" color="#fff" /> : <Ionicons name="cloud-upload-outline" size={16} color="#fff" />}
                  <Text style={st.btnText}>{ocupado ? 'Enviando…' : 'Enviar documento'}</Text>
                </TouchableOpacity>
              ) : null)}
              {!!d.onboardingUrl && d.status !== 'PENDING' && (
                <Text style={st.docSub}>Abre a página segura do Asaas (pode pedir uma selfie).</Text>
              )}
            </View>
          )
        })
      )}

      <TouchableOpacity style={st.refresh} onPress={() => q.refetch()} disabled={q.isFetching}>
        <Ionicons name="refresh" size={14} color={colors.primary} />
        <Text style={st.refreshText}>{q.isFetching ? 'Atualizando…' : 'Atualizar situação'}</Text>
      </TouchableOpacity>
    </View>
  )
}

const st = StyleSheet.create({
  loading: { paddingVertical: 18, alignItems: 'center' },
  retry: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
  retryText: { flex: 1, fontSize: 13, color: colors.primary, fontWeight: '600' },
  banner: { flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, alignItems: 'flex-start' },
  bannerTitle: { fontSize: 14, fontWeight: '800', color: colors.text, marginBottom: 2 },
  bannerText: { flex: 1, fontSize: 12.5, color: '#5C4538', lineHeight: 18 },
  motivo: { fontSize: 12.5, color: '#B91C1C', marginTop: 6, fontWeight: '600' },
  etapas: { marginTop: 12, gap: 8 },
  etapa: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  etapaLabel: { flex: 1, fontSize: 13.5, color: colors.text, fontWeight: '600' },
  chip: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
  chipText: { fontSize: 11.5, fontWeight: '800' },
  hint: { fontSize: 12.5, color: '#8A7468', marginTop: 12, lineHeight: 18 },
  doc: { marginTop: 12, padding: 12, borderRadius: 12, backgroundColor: '#FFF8F3', borderWidth: 1, borderColor: '#F3E4D9' },
  docHead: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  docTitle: { flex: 1, fontSize: 14, fontWeight: '800', color: colors.text },
  docSub: { fontSize: 12, color: '#8A7468', marginTop: 4, lineHeight: 17 },
  btn: {
    marginTop: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: colors.primary, borderRadius: 10, paddingVertical: 11,
  },
  btnText: { color: '#fff', fontWeight: '800', fontSize: 14 },
  refresh: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', marginTop: 12, paddingVertical: 4 },
  refreshText: { fontSize: 13, color: colors.primary, fontWeight: '700' },
})
