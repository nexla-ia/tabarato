import { PaymentsService } from './payments.service'

function make(status: { general: string } | Error) {
  const prisma = { store: { update: jest.fn().mockResolvedValue({}) } }
  const asaas = {
    getAccountStatus: status instanceof Error ? jest.fn().mockRejectedValue(status) : jest.fn().mockResolvedValue(status),
  }
  const crypto = { decrypt: jest.fn((v: string) => v.replace('enc:', '')) }
  const config = { get: jest.fn() }
  const svc = new PaymentsService(
    config as any, prisma as any, {} as any, {} as any, {} as any, asaas as any, {} as any, {} as any, crypto as any,
  )
  return { svc, prisma, asaas }
}

describe('PaymentsService.storeCanReceive (subconta obrigatória)', () => {
  it('sem subconta → não recebe', async () => {
    const { svc, asaas } = make({ general: 'APPROVED' })
    expect(await svc.storeCanReceive({ id: 's1', asaasWalletId: null })).toBe(false)
    expect(asaas.getAccountStatus).not.toHaveBeenCalled()
  })

  it('já gravada como APPROVED → recebe sem consultar o Asaas', async () => {
    const { svc, asaas } = make({ general: 'PENDING' })
    expect(await svc.storeCanReceive({ id: 's1', asaasWalletId: 'w', asaasApiKey: 'enc:K', asaasAccountStatus: 'APPROVED' })).toBe(true)
    expect(asaas.getAccountStatus).not.toHaveBeenCalled()
  })

  it('pendente gravada mas aprovada no Asaas agora → recebe e grava (o split lê do objeto)', async () => {
    const { svc, prisma, asaas } = make({ general: 'APPROVED' })
    const store: any = { id: 's1', asaasWalletId: 'w', asaasApiKey: 'enc:K', asaasAccountStatus: 'PENDING' }
    expect(await svc.storeCanReceive(store)).toBe(true)
    expect(asaas.getAccountStatus).toHaveBeenCalledWith('K')
    expect(store.asaasAccountStatus).toBe('APPROVED')
    expect(prisma.store.update).toHaveBeenCalled()
  })

  it('ainda pendente no Asaas → não recebe', async () => {
    const { svc } = make({ general: 'PENDING' })
    expect(await svc.storeCanReceive({ id: 's1', asaasWalletId: 'w', asaasApiKey: 'enc:K', asaasAccountStatus: null })).toBe(false)
  })

  it('Asaas fora do ar → não recebe (não deixa vender sem saber)', async () => {
    const { svc } = make(new Error('timeout'))
    expect(await svc.storeCanReceive({ id: 's1', asaasWalletId: 'w', asaasApiKey: 'enc:K', asaasAccountStatus: 'PENDING' })).toBe(false)
  })
})
