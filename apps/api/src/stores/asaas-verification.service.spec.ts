import { BadRequestException } from '@nestjs/common'
import { AsaasVerificationService } from './asaas-verification.service'

function make(over: { store?: any; asaas?: any } = {}) {
  const store = { id: 's1', userId: 'u1', asaasApiKey: 'enc:KEY', asaasWalletId: 'wal1', asaasAccountStatus: 'PENDING', ...(over.store ?? {}) }
  const prisma = {
    store: { findUnique: jest.fn().mockResolvedValue(store), update: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
    user: { findUnique: jest.fn().mockResolvedValue({ pushToken: 'ExponentPushToken[x]' }) },
  }
  const asaas = {
    enabled: true,
    getAccountStatus: jest.fn().mockResolvedValue({ commercialInfo: 'APPROVED', bankAccountInfo: 'PENDING', documentation: 'PENDING', general: 'PENDING' }),
    getAccountDocuments: jest.fn().mockResolvedValue({ rejectReasons: null, groups: [] }),
    uploadAccountDocument: jest.fn().mockResolvedValue({ id: 'f1', status: 'PENDING' }),
    ...(over.asaas ?? {}),
  }
  const crypto = { decrypt: jest.fn((v: string) => v.replace('enc:', '')) }
  const push = { send: jest.fn().mockResolvedValue(undefined) }
  const notifications = { create: jest.fn().mockResolvedValue({}) }
  const svc = new AsaasVerificationService(prisma as any, asaas as any, crypto as any, push as any, notifications as any)
  return { svc, prisma, asaas, push, notifications }
}

describe('AsaasVerificationService', () => {
  it('grava a situação e avisa o lojista quando a subconta é APROVADA', async () => {
    const { svc, prisma, push, notifications } = make({
      asaas: { getAccountStatus: jest.fn().mockResolvedValue({ commercialInfo: 'APPROVED', bankAccountInfo: 'APPROVED', documentation: 'APPROVED', general: 'APPROVED' }) },
    })
    await svc.atualizarSituacao('s1')
    expect(prisma.store.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ asaasAccountStatus: 'APPROVED' }) }))
    expect(notifications.create).toHaveBeenCalledWith('u1', 'PAYMENT', 'Conta de recebimento aprovada', expect.any(String), { screen: 'store-settings' })
    expect(push.send).toHaveBeenCalled()
  })

  it('não avisa de novo se a situação não mudou', async () => {
    const { svc, push } = make({ store: { asaasAccountStatus: 'PENDING' } })
    await svc.atualizarSituacao('s1')
    expect(push.send).not.toHaveBeenCalled()
  })

  it('documento com link do Asaas não pode ser enviado pelo app', async () => {
    const { svc } = make({
      asaas: { getAccountDocuments: jest.fn().mockResolvedValue({ rejectReasons: null, groups: [
        { id: 'g1', type: 'IDENTIFICATION', status: 'NOT_SENT', title: 'Documento com foto', description: null, responsible: null, onboardingUrl: 'https://asaas/x' },
        { id: 'g2', type: 'SOCIAL_CONTRACT', status: 'NOT_SENT', title: 'Contrato social', description: null, responsible: null, onboardingUrl: null },
      ] }) },
    })
    const v = await svc.verificacao('u1')
    expect(v.documents.find((d) => d.id === 'g1')?.canUpload).toBe(false)
    expect(v.documents.find((d) => d.id === 'g2')?.canUpload).toBe(true)

    const file = { buffer: Buffer.from('x'), originalname: 'a.pdf', mimetype: 'application/pdf' } as any
    await expect(svc.enviarDocumento('u1', 'g1', file)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('RG e selfie de subconta comum vão pelo login do Asaas, com o e-mail da subconta', async () => {
    const descricao = 'Para enviar esse documento acesse nosso aplicativo ou utilize o link de onboarding.'
    const { svc, asaas } = make({
      store: { id: 'abcdef12-0000', user: { email: 'iracema@gmail.com' } },
      asaas: { getAccountDocuments: jest.fn().mockResolvedValue({ rejectReasons: null, groups: [
        { id: 'g1', type: 'IDENTIFICATION_SELFIE', status: 'NOT_SENT', title: 'Selfie', description: descricao, responsible: 'IRACEMA', onboardingUrl: null },
        { id: 'g2', type: 'IDENTIFICATION', status: 'NOT_SENT', title: 'RG', description: descricao, responsible: 'IRACEMA', onboardingUrl: null },
      ] }) },
    })
    const v = await svc.verificacao('u1')
    for (const d of v.documents) {
      expect(d.canUpload).toBe(false)
      expect(d.onboardingUrl).toBe('https://www.asaas.com/login/auth')
      expect(d.description).toContain('iracema+lojaabcdef12@gmail.com')
    }
    const file = { buffer: Buffer.from('x'), originalname: 'rg.pdf', mimetype: 'application/pdf' } as any
    await expect(svc.enviarDocumento('u1', 'g2', file)).rejects.toBeInstanceOf(BadRequestException)
    expect(asaas.uploadAccountDocument).not.toHaveBeenCalled()
  })

  it('envia o arquivo ao Asaas com o tipo do grupo', async () => {
    const { svc, asaas } = make({
      asaas: { getAccountDocuments: jest.fn().mockResolvedValue({ rejectReasons: null, groups: [
        { id: 'g2', type: 'SOCIAL_CONTRACT', status: 'NOT_SENT', title: 'Contrato social', description: null, responsible: null, onboardingUrl: null },
      ] }) },
    })
    const file = { buffer: Buffer.from('x'), originalname: 'contrato.pdf', mimetype: 'application/pdf' } as any
    const r = await svc.enviarDocumento('u1', 'g2', file)
    expect(r.status).toBe('PENDING')
    expect(asaas.uploadAccountDocument).toHaveBeenCalledWith('KEY', 'g2', expect.objectContaining({ filename: 'contrato.pdf' }), 'SOCIAL_CONTRACT')
  })

  it('lista indisponível (subconta não white label) não quebra a tela', async () => {
    const { svc } = make({ asaas: { getAccountDocuments: jest.fn().mockRejectedValue(new Error('403')) } })
    const v = await svc.verificacao('u1')
    expect(v.documentosIndisponiveis).toBe(true)
    expect(v.documents).toEqual([])
    expect(v.status?.general).toBe('PENDING')
  })
})
