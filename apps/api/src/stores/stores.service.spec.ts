import { BadRequestException, ConflictException } from '@nestjs/common'
import { StoresService } from './stores.service'

// Service com dependências mockadas (unitário puro, sem DB).
function makeService(over: any = {}) {
  const prisma = {
    store: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
    withdrawal: {
      create: jest.fn(), update: jest.fn(), delete: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]),
    },
    ...(over.prisma ?? {}),
  }
  const wallet = { debit: jest.fn(), credit: jest.fn(), findByOwner: jest.fn(), ...(over.wallet ?? {}) }
  const asaas = { enabled: false, moneyInEnabled: false, createPixTransfer: jest.fn(), getBalance: jest.fn(), createAccount: jest.fn(), ...(over.asaas ?? {}) }
  const mpOauth = {}
  const crypto = { encrypt: jest.fn((v: string) => `enc:${v}`), decrypt: jest.fn((v: string) => v), ...(over.crypto ?? {}) }

  const svc = new StoresService(prisma as any, wallet as any, mpOauth as any, asaas as any, crypto as any)
  return { svc, prisma, wallet, asaas, crypto }
}

describe('StoresService.requestWithdrawal', () => {
  it('exige chave PIX cadastrada (sem debitar)', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: null })
    await expect(svc.requestWithdrawal('u1', 50)).rejects.toBeInstanceOf(BadRequestException)
    expect(wallet.debit).not.toHaveBeenCalled()
  })

  it('bloqueia duplo-envio (saque em andamento recente)', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave' })
    prisma.withdrawal.findFirst.mockResolvedValue({ id: 'w0', status: 'PROCESSING' })
    await expect(svc.requestWithdrawal('u1', 50)).rejects.toBeInstanceOf(ConflictException)
    expect(wallet.debit).not.toHaveBeenCalled()
  })

  it('Asaas ligado + sucesso → debita, cria saque STORE e marca PROCESSING', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn().mockResolvedValue({ id: 'tr1', status: 'PENDING', authorized: true }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave' })
    prisma.withdrawal.findFirst.mockResolvedValue(null)
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1', ownerId: 's1', amount: 50 })
    prisma.withdrawal.update.mockResolvedValue({})

    await svc.requestWithdrawal('u1', 50)

    expect(prisma.withdrawal.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ ownerType: 'STORE', ownerId: 's1' }) }),
    )
    expect(wallet.debit).toHaveBeenCalledWith('s1', 'STORE', 50, expect.any(String), 'saque-w1')
    expect(asaas.createPixTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ externalReference: 'w1', pixAddressKey: 'chave', value: 50 }),
    )
    expect(prisma.withdrawal.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'w1' }, data: expect.objectContaining({ status: 'PROCESSING', asaasTransferId: 'tr1' }) }),
    )
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('Asaas ligado + falha → ESTORNA a carteira STORE, marca FAILED e lança erro', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn().mockRejectedValue(new Error('erro asaas')) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave' })
    prisma.withdrawal.findFirst.mockResolvedValue(null)
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1', ownerId: 's1', amount: 50 })
    prisma.withdrawal.update.mockResolvedValue({})

    await expect(svc.requestWithdrawal('u1', 50)).rejects.toBeInstanceOf(BadRequestException)

    expect(wallet.credit).toHaveBeenCalledWith('s1', 'STORE', 50, expect.any(String), 'estorno-saque-w1')
    expect(prisma.withdrawal.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    )
  })

  it('Asaas desligado → saque fica PENDING (fila manual), sem transferência', async () => {
    const { svc, prisma, wallet, asaas } = makeService({ asaas: { enabled: false } })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave' })
    prisma.withdrawal.findFirst.mockResolvedValue(null)
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1', ownerId: 's1', amount: 50 })

    await svc.requestWithdrawal('u1', 50)

    expect(wallet.debit).toHaveBeenCalledWith('s1', 'STORE', 50, expect.any(String), 'saque-w1')
    expect(asaas.createPixTransfer).not.toHaveBeenCalled()
    expect(prisma.withdrawal.update).not.toHaveBeenCalled()
  })
})

describe('StoresService — split (subconta Asaas)', () => {
  it('saque no modo split → transfere da SUBCONTA (apiKey), sem debitar carteira', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn().mockResolvedValue({ id: 'tr1' }) },
      wallet: { findByOwner: jest.fn().mockResolvedValue({ balance: 0, transactions: [] }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave', asaasWalletId: 'wal1', asaasApiKey: 'enc:KEY' })
    prisma.withdrawal.findFirst.mockResolvedValue(null)
    prisma.withdrawal.create.mockResolvedValue({ id: 'sw1' })
    prisma.withdrawal.update.mockResolvedValue({})

    await svc.requestWithdrawal('u1', 30)

    expect(wallet.debit).not.toHaveBeenCalled() // não mexe na carteira da plataforma
    expect(asaas.createPixTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ externalReference: 'sw1', pixAddressKey: 'chave', apiKey: expect.any(String) }),
    )
  })

  it('findWallet no modo split → saldo vem da subconta', async () => {
    const { svc, prisma, asaas } = makeService({
      asaas: { getBalance: jest.fn().mockResolvedValue(42) },
      wallet: { findByOwner: jest.fn().mockResolvedValue({ balance: 0, transactions: [] }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'k', asaasWalletId: 'wal1', asaasApiKey: 'enc:KEY' })

    const res: any = await svc.findWallet('u1')
    expect(res.balance).toBe(42)
    expect(res.source).toBe('ASAAS')
    expect(asaas.getBalance).toHaveBeenCalled()
  })

  it('findWallet com subconta SOMA a carteira interna (vendas de antes da aprovação)', async () => {
    const { svc, prisma } = makeService({
      asaas: { getBalance: jest.fn().mockResolvedValue(10) },
      wallet: { findByOwner: jest.fn().mockResolvedValue({ balance: 4.5, transactions: [] }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'k', asaasWalletId: 'wal1', asaasApiKey: 'enc:KEY' })

    const res: any = await svc.findWallet('u1')
    expect(res.balance).toBe(14.5)
    expect(res.platformBalance).toBe(4.5)
    expect(res.subaccountBalance).toBe(10)
  })

  it('saque com subconta mas saldo na carteira interna → sai da carteira (conta da plataforma)', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn().mockResolvedValue({ id: 'tr1' }) },
      wallet: { debit: jest.fn(), credit: jest.fn(), findByOwner: jest.fn().mockResolvedValue({ balance: 50, transactions: [] }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave', asaasWalletId: 'wal1', asaasApiKey: 'enc:KEY' })
    prisma.withdrawal.findFirst.mockResolvedValue(null)
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1' })
    prisma.withdrawal.update.mockResolvedValue({})

    await svc.requestWithdrawal('u1', 30)

    expect(wallet.debit).toHaveBeenCalledWith('s1', 'STORE', 30, expect.any(String), 'saque-w1')
    expect(asaas.createPixTransfer).toHaveBeenCalledWith(expect.not.objectContaining({ apiKey: expect.anything() }))
  })

  it('saque maior que a carteira interna (e ela não está zerada) → pede pra sacar ela primeiro', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn() },
      wallet: { debit: jest.fn(), findByOwner: jest.fn().mockResolvedValue({ balance: 4.5, transactions: [] }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave', asaasWalletId: 'wal1', asaasApiKey: 'enc:KEY' })
    prisma.withdrawal.findFirst.mockResolvedValue(null)

    await expect(svc.requestWithdrawal('u1', 30)).rejects.toThrow(/Saque primeiro R\$ 4,50/)
    expect(wallet.debit).not.toHaveBeenCalled()
    expect(asaas.createPixTransfer).not.toHaveBeenCalled()
  })

  it('onboarding cria a subconta e guarda a apiKey CRIPTOGRAFADA', async () => {
    const { svc, prisma, asaas, crypto } = makeService({
      asaas: { createAccount: jest.fn().mockResolvedValue({ id: 'acc1', walletId: 'wal1', apiKey: 'RAWKEY' }) },
    })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', status: 'APPROVED', cnpj: '11222333000144', name: 'Loja', phone: '6699999', address: 'Rua X', asaasWalletId: null, user: { email: 'a@b.c' } })
    prisma.store.update = jest.fn().mockResolvedValue({})

    await svc.createAsaasAccount('u1', { postalCode: '76980000', addressNumber: '10', province: 'Centro', incomeValue: 5000, mandateAccepted: true, termsVersion: '2026-12-21' } as any)

    expect(asaas.createAccount).toHaveBeenCalledWith(expect.objectContaining({ cpfCnpj: '11222333000144', email: expect.stringContaining('+loja'), name: 'Loja' }))
    expect(crypto.encrypt).toHaveBeenCalledWith('RAWKEY')
    expect(prisma.store.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ asaasWalletId: 'wal1', asaasApiKey: 'enc:RAWKEY', asaasOnboarded: true, termsVersion: '2026-12-21' }) }),
    )
  })

  it('loja ainda em análise não abre subconta (o Asaas cobra por subconta criada)', async () => {
    const { svc, prisma, asaas } = makeService({ asaas: { createAccount: jest.fn() } })
    prisma.store.findUnique.mockResolvedValue({ id: 's1', status: 'PENDING', cnpj: '1', phone: '6', asaasWalletId: null, user: { email: 'a@b.c' } })
    await expect(svc.createAsaasAccount('u1', { postalCode: '1', addressNumber: '1', province: 'C', incomeValue: 1 } as any)).rejects.toThrow(/em análise/)
    expect(asaas.createAccount).not.toHaveBeenCalled()
  })

  it('chave PIX CPF/CNPJ de terceiro é recusada; a do lojista passa', async () => {
    const { svc, prisma } = makeService()
    prisma.store.findUnique.mockResolvedValue({ id: 's1', cnpj: '11.222.333/0001-44', pixKeyType: null })
    prisma.user = { findUnique: jest.fn().mockResolvedValue({ cpf: '12345678900' }) }
    prisma.store.update = jest.fn().mockResolvedValue({})
    await expect(svc.updatePixKey('u1', '99999999999', 'CPF')).rejects.toThrow(/titular/)
    await expect(svc.updatePixKey('u1', '123.456.789-00', 'CPF')).resolves.toEqual(expect.objectContaining({ pixKeyType: 'CPF' }))
    await expect(svc.updatePixKey('u1', '11222333000144', 'CNPJ')).resolves.toBeTruthy()
    await expect(svc.updatePixKey('u1', 'loja@x.com', 'EMAIL')).resolves.toBeTruthy()
  })
})

describe('StoresService.findWallet', () => {
  it('esconde o par saque/estorno de um saque falhado', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.store.findUnique.mockResolvedValue({ id: 's1', pixKey: 'chave' })
    wallet.findByOwner.mockResolvedValue({
      balance: 100,
      transactions: [
        { referenceId: 'credito-entrega-1' },
        { referenceId: 'saque-w1' },
        { referenceId: 'estorno-saque-w1' },
        { referenceId: 'saque-w2' }, // saque concluído (sem estorno) → aparece
      ],
    })
    const res = await svc.findWallet('u1')
    const refs = res.transactions.map((t: any) => t.referenceId)
    expect(refs).toEqual(['credito-entrega-1', 'saque-w2'])
    expect(res.pixKey).toBe('chave')
  })
})


describe('StoresService — aceite dos Termos do Lojista', () => {
  const dto: any = {
    cnpj: '12345678000199', name: 'Loja', lat: -12.7, lng: -60.1, address: 'Rua X, 1',
  }

  it('grava quando e qual versão foi aceita no cadastro', async () => {
    const { svc, prisma } = makeService()
    prisma.store.findUnique.mockResolvedValue(null)
    prisma.store.create.mockResolvedValue({ id: 's1' })

    await svc.create('u1', { ...dto, acceptedTerms: true, termsVersion: '2026-10-06' })

    const data = prisma.store.create.mock.calls[0][0].data
    expect(data.termsVersion).toBe('2026-10-06')
    expect(data.termsAcceptedAt).toBeInstanceOf(Date)
    // Não são colunas — não podem vazar pro Prisma.
    expect(data).not.toHaveProperty('acceptedTerms')
  })

  it('APK antigo (sem o campo) ainda cria a loja, só que sem aceite registrado', async () => {
    const { svc, prisma } = makeService()
    prisma.store.findUnique.mockResolvedValue(null)
    prisma.store.create.mockResolvedValue({ id: 's1' })

    await svc.create('u1', { ...dto })

    const data = prisma.store.create.mock.calls[0][0].data
    expect(data.termsAcceptedAt).toBeUndefined()
    expect(data.status).toBe('PENDING')
  })

  it('acceptTerms registra o aceite da loja existente', async () => {
    const { svc, prisma } = makeService()
    prisma.store.findUnique.mockResolvedValue({ id: 's1' })
    prisma.store.update.mockResolvedValue({})

    const out = await svc.acceptTerms('u1', '2026-10-06')

    expect(prisma.store.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's1' },
        data: expect.objectContaining({ termsVersion: '2026-10-06', termsAcceptedAt: expect.any(Date) }),
      }),
    )
    expect(out.version).toBe('2026-10-06')
  })
})
