import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { CouriersService } from './couriers.service'

// Constrói o service com todas as dependências mockadas (teste unitário puro, sem DB).
function makeService(over: any = {}) {
  // "tx" usado dentro de prisma.$transaction (crédito de entregador/loja na entrega).
  const tx = {
    delivery: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    order: { update: jest.fn().mockResolvedValue({}) },
    wallet: { upsert: jest.fn().mockResolvedValue({ id: 'w-owner' }), update: jest.fn().mockResolvedValue({}) },
    transaction: { create: jest.fn().mockResolvedValue({}) },
    ...(over.tx ?? {}),
  }
  const prisma = {
    courier: { findUnique: jest.fn(), update: jest.fn() },
    withdrawal: {
      create: jest.fn(), update: jest.fn(), updateMany: jest.fn(),
      findUnique: jest.fn(), findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0),
    },
    delivery: {
      findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(),
      count: jest.fn(), updateMany: jest.fn(),
    },
    order: { updateMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
    // $transaction executa o callback com um "tx" mockado (mesma forma do client).
    $transaction: jest.fn(async (cb: any) => cb(tx)),
    ...(over.prisma ?? {}),
  }
  const wallet = { debit: jest.fn(), credit: jest.fn(), ...(over.wallet ?? {}) }
  const asaas = { enabled: false, createPixTransfer: jest.fn(), getTransfer: jest.fn(), ...(over.asaas ?? {}) }
  const uploads = { signDocuments: jest.fn().mockResolvedValue({}), ...(over.uploads ?? {}) }
  const matching = { cancelMatching: jest.fn(), startMatching: jest.fn().mockResolvedValue(undefined), ...(over.matching ?? {}) }
  const gateway = { evictUserFromOrder: jest.fn().mockResolvedValue(undefined), ...(over.gateway ?? {}) }
  const settings = { commissionFor: jest.fn().mockResolvedValue(0), courierFeeFor: jest.fn().mockResolvedValue(0), get: jest.fn(), ...(over.settings ?? {}) }
  const config = { get: jest.fn(), ...(over.config ?? {}) }
  const push = { send: jest.fn().mockResolvedValue(undefined), ...(over.push ?? {}) }
  const notifications = { create: jest.fn().mockResolvedValue(undefined), ...(over.notifications ?? {}) }
  const loyalty = { earnPoints: jest.fn().mockResolvedValue(undefined), grantReferralBonus: jest.fn().mockResolvedValue(undefined), ...(over.loyalty ?? {}) }
  // payoutCourier: por padrão NÃO paga via MP → cai na carteira (modelo atual).
  const mpOauth = { payoutCourier: jest.fn().mockResolvedValue({ done: false }), ...(over.mpOauth ?? {}) }

  const svc = new CouriersService(
    prisma as any, push as any, wallet as any, notifications as any, loyalty as any,
    config as any, mpOauth as any, asaas as any, uploads as any, settings as any, matching as any, gateway as any,
  )
  return { svc, prisma, tx, wallet, asaas, uploads, matching, gateway, settings, config, push, notifications, loyalty, mpOauth }
}

describe('CouriersService.requestWithdrawal', () => {
  it('bloqueia saque de entregador suspenso (sem debitar)', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'SUSPENDED', pixKey: 'k' })
    await expect(svc.requestWithdrawal('u1', 50)).rejects.toBeInstanceOf(ForbiddenException)
    expect(wallet.debit).not.toHaveBeenCalled()
  })

  it('exige chave PIX cadastrada', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED', pixKey: null })
    await expect(svc.requestWithdrawal('u1', 50)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('Asaas ligado + sucesso → debita, cria saque e marca PROCESSING', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn().mockResolvedValue({ id: 'tr1', status: 'PENDING', authorized: true }) },
    })
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED', pixKey: 'chave', pixKeyType: 'CPF' })
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1', courierId: 'c1', amount: 50 })
    prisma.withdrawal.update.mockResolvedValue({})

    await svc.requestWithdrawal('u1', 50)

    expect(wallet.debit).toHaveBeenCalled()
    expect(asaas.createPixTransfer).toHaveBeenCalledWith(
      expect.objectContaining({ externalReference: 'w1', pixAddressKey: 'chave', pixAddressKeyType: 'CPF', value: 50 }),
    )
    expect(prisma.withdrawal.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'w1' }, data: expect.objectContaining({ status: 'PROCESSING', asaasTransferId: 'tr1' }) }),
    )
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('Asaas ligado + falha → ESTORNA a carteira, marca FAILED e lança erro', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, createPixTransfer: jest.fn().mockRejectedValue(new Error('saldo insuficiente')) },
    })
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED', pixKey: 'chave', pixKeyType: 'CPF' })
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1', courierId: 'c1', amount: 50 })
    prisma.withdrawal.update.mockResolvedValue({})

    await expect(svc.requestWithdrawal('u1', 50)).rejects.toBeInstanceOf(BadRequestException)

    expect(wallet.credit).toHaveBeenCalledWith('c1', 'COURIER', 50, expect.any(String), expect.stringContaining('estorno-'))
    expect(prisma.withdrawal.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    )
  })

  it('Asaas desligado → saque fica PENDING (fila manual), sem chamar transferência', async () => {
    const { svc, prisma, wallet, asaas } = makeService({ asaas: { enabled: false } })
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED', pixKey: 'chave' })
    prisma.withdrawal.create.mockResolvedValue({ id: 'w1', courierId: 'c1', amount: 50 })

    await svc.requestWithdrawal('u1', 50)

    expect(wallet.debit).toHaveBeenCalled()
    expect(asaas.createPixTransfer).not.toHaveBeenCalled()
    expect(prisma.withdrawal.update).not.toHaveBeenCalled()
  })
})

describe('CouriersService.handleAsaasTransferWebhook', () => {
  it('TRANSFER_DONE → marca DONE, sem estorno', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', courierId: 'c1', amount: 50, status: 'PROCESSING' })
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 1 })

    await svc.handleAsaasTransferWebhook('TRANSFER_DONE', { externalReference: 'w1' })

    expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'w1', status: 'PROCESSING' }, data: { status: 'DONE' } }),
    )
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('TRANSFER_FAILED (transição efetivada) → estorna a carteira', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', courierId: 'c1', amount: 50, status: 'PROCESSING' })
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 1 })

    await svc.handleAsaasTransferWebhook('TRANSFER_FAILED', { externalReference: 'w1', failReason: 'x' })

    expect(wallet.credit).toHaveBeenCalledWith('c1', 'COURIER', 50, expect.any(String), 'estorno-saque-w1')
  })

  it('TRANSFER_FAILED idempotente (count=0) → NÃO estorna de novo', async () => {
    const { svc, prisma, wallet } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', courierId: 'c1', amount: 50, status: 'FAILED' })
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 0 })

    await svc.handleAsaasTransferWebhook('TRANSFER_FAILED', { externalReference: 'w1' })

    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('saque inexistente → no-op', async () => {
    const { svc, prisma } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue(null)
    await svc.handleAsaasTransferWebhook('TRANSFER_DONE', { externalReference: 'nao-existe' })
    expect(prisma.withdrawal.updateMany).not.toHaveBeenCalled()
  })

  // H1: TRANSFER_FAILED forjado NÃO pode estornar um saque que na verdade saiu.
  it('TRANSFER_FAILED forjado mas status REAL=DONE → NÃO estorna (re-consulta o Asaas)', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockResolvedValue({ id: 'tr1', status: 'DONE' }) },
    })
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', ownerId: 'c1', ownerType: 'COURIER', amount: 50, status: 'PROCESSING', asaasTransferId: 'tr1' })

    await svc.handleAsaasTransferWebhook('TRANSFER_FAILED', { externalReference: 'w1' })

    expect(asaas.getTransfer).toHaveBeenCalledWith('tr1')
    expect(prisma.withdrawal.updateMany).not.toHaveBeenCalled()
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('TRANSFER_FAILED com status REAL=FAILED → estorna', async () => {
    const { svc, prisma, wallet, asaas } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockResolvedValue({ id: 'tr1', status: 'FAILED' }) },
    })
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', ownerId: 'c1', ownerType: 'COURIER', amount: 50, status: 'PROCESSING', asaasTransferId: 'tr1' })
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 1 })

    await svc.handleAsaasTransferWebhook('TRANSFER_FAILED', { externalReference: 'w1' })

    expect(wallet.credit).toHaveBeenCalledWith('c1', 'COURIER', 50, expect.any(String), 'estorno-saque-w1')
  })
})

describe('CouriersService.authorizeAsaasTransfer', () => {
  it('sem ref → REFUSED', async () => {
    const { svc } = makeService()
    expect(await svc.authorizeAsaasTransfer({})).toEqual(expect.objectContaining({ status: 'REFUSED' }))
  })
  it('ref sem saque casado → REFUSED', async () => {
    const { svc, prisma } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue(null)
    expect(await svc.authorizeAsaasTransfer({ transfer: { externalReference: 'x' } })).toEqual(expect.objectContaining({ status: 'REFUSED' }))
  })
  it('saque casado em PROCESSING → APPROVED', async () => {
    const { svc, prisma } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', status: 'PROCESSING' })
    expect(await svc.authorizeAsaasTransfer({ transfer: { externalReference: 'w1' } })).toEqual({ status: 'APPROVED' })
  })
  it('valor diferente do saque → REFUSED', async () => {
    const { svc, prisma } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', status: 'PROCESSING', amount: 50 })
    expect(await svc.authorizeAsaasTransfer({ transfer: { externalReference: 'w1', value: 500 } }))
      .toEqual(expect.objectContaining({ status: 'REFUSED' }))
  })
  it('saque da loja p/ CPF/CNPJ de terceiro → REFUSED; p/ o do lojista → APPROVED', async () => {
    const store = { findUnique: jest.fn().mockResolvedValue({ cnpj: '12.345.678/0001-90', user: { cpf: '111.222.333-44' } }) }
    const { svc, prisma } = makeService({ prisma: { store } })
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', status: 'PROCESSING', amount: 50, ownerType: 'STORE', ownerId: 's1' })
    const com = (cpfCnpj: string) => ({ transfer: { externalReference: 'w1', value: 50, bankAccount: { cpfCnpj } } })
    expect(await svc.authorizeAsaasTransfer(com('99988877766'))).toEqual(expect.objectContaining({ status: 'REFUSED' }))
    expect(await svc.authorizeAsaasTransfer(com('12345678000190'))).toEqual({ status: 'APPROVED' })
    expect(await svc.authorizeAsaasTransfer(com('11122233344'))).toEqual({ status: 'APPROVED' })
  })
  it('saque já DONE → REFUSED (não reaprova operação antiga)', async () => {
    const { svc, prisma } = makeService()
    prisma.withdrawal.findUnique.mockResolvedValue({ id: 'w1', status: 'DONE' })
    expect(await svc.authorizeAsaasTransfer({ transfer: { externalReference: 'w1' } })).toEqual(expect.objectContaining({ status: 'REFUSED' }))
  })
})

describe('CouriersService.resubmitDocument', () => {
  it('recusa reenvio se a conta já está APPROVED', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED' })
    await expect(svc.resubmitDocument('u1', 'cnh', 'path')).rejects.toBeInstanceOf(BadRequestException)
  })

  it('reenvio zera o status do doc e volta a conta pra PENDING', async () => {
    const { svc, prisma, uploads } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'REJECTED' })
    prisma.courier.update.mockResolvedValue({ id: 'c1', cnhPhotoUrl: 'newpath' })

    await svc.resubmitDocument('u1', 'cnh', 'newpath')

    expect(prisma.courier.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'c1' },
        data: expect.objectContaining({ status: 'PENDING', cnhPhotoUrl: 'newpath', cnhStatus: null }),
      }),
    )
    expect(uploads.signDocuments).toHaveBeenCalled()
  })
})

describe('CouriersService.findAvailableDeliveries (guardas de PII)', () => {
  it('não-APROVADO → lista vazia (não enumera endereços)', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'PENDING', isOnline: true, currentLat: 1, currentLng: 1 })
    expect(await svc.findAvailableDeliveries('u1')).toEqual([])
    expect(prisma.delivery.findMany).not.toHaveBeenCalled()
  })
  it('offline → lista vazia', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED', isOnline: false, currentLat: 1, currentLng: 1 })
    expect(await svc.findAvailableDeliveries('u1')).toEqual([])
  })
  it('sem localização → lista vazia', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', status: 'APPROVED', isOnline: true, currentLat: null, currentLng: null })
    expect(await svc.findAvailableDeliveries('u1')).toEqual([])
  })
})

describe('CouriersService.acceptDelivery', () => {
  const approved = { id: 'c1', status: 'APPROVED', isOnline: true, currentLat: -12.7, currentLng: -60.1 }

  it('recusa entregador não aprovado', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ ...approved, status: 'SUSPENDED' })
    await expect(svc.acceptDelivery('u1', 'd1')).rejects.toBeInstanceOf(ForbiddenException)
  })
  it('recusa offline', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ ...approved, isOnline: false })
    await expect(svc.acceptDelivery('u1', 'd1')).rejects.toBeInstanceOf(ForbiddenException)
  })
  it('recusa sem localização', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ ...approved, currentLat: null, currentLng: null })
    await expect(svc.acceptDelivery('u1', 'd1')).rejects.toBeInstanceOf(ForbiddenException)
  })
  it('pré-checagem: já tem entrega ativa → Conflict', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue(approved)
    prisma.delivery.count.mockResolvedValueOnce(1) // activeCount
    await expect(svc.acceptDelivery('u1', 'd1')).rejects.toBeInstanceOf(ConflictException)
  })
  it('claim perdido (count=0) → Conflict', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue(approved)
    prisma.delivery.count.mockResolvedValueOnce(0)
    prisma.delivery.findUnique.mockResolvedValueOnce({ id: 'd1', courierId: null, status: 'SEARCHING_COURIER', order: { store: { lat: -12.7, lng: -60.1 } } })
    prisma.delivery.updateMany.mockResolvedValueOnce({ count: 0 })
    await expect(svc.acceptDelivery('u1', 'd1')).rejects.toBeInstanceOf(ConflictException)
  })
  it('claim-then-verify: acabou com 2 ativas → devolve ao pool e recusa', async () => {
    const { svc, prisma, matching } = makeService()
    prisma.courier.findUnique.mockResolvedValue(approved)
    prisma.delivery.count.mockResolvedValueOnce(0).mockResolvedValueOnce(2) // pré=0, pós=2
    prisma.delivery.findUnique.mockResolvedValueOnce({ id: 'd1', courierId: null, status: 'SEARCHING_COURIER', order: { store: { lat: -12.7, lng: -60.1 } } })
    prisma.delivery.updateMany.mockResolvedValueOnce({ count: 1 }) // claim
      .mockResolvedValueOnce({ count: 1 }) // release
    await expect(svc.acceptDelivery('u1', 'd1')).rejects.toBeInstanceOf(ConflictException)
    // 2ª chamada de updateMany = devolução ao pool
    expect(prisma.delivery.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ data: { courierId: null, status: 'SEARCHING_COURIER' } }),
    )
    expect(matching.cancelMatching).not.toHaveBeenCalled()
  })
  it('caminho feliz: 1 ativa → cancela matching e retorna', async () => {
    const { svc, prisma, matching } = makeService()
    prisma.courier.findUnique.mockResolvedValue(approved)
    prisma.delivery.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1)
    prisma.delivery.findUnique
      .mockResolvedValueOnce({ id: 'd1', courierId: null, status: 'SEARCHING_COURIER', order: { store: { lat: -12.7, lng: -60.1 } } })
      .mockResolvedValueOnce({ id: 'd1', status: 'COURIER_HEADING_TO_STORE' })
    prisma.delivery.updateMany.mockResolvedValueOnce({ count: 1 })
    const r = await svc.acceptDelivery('u1', 'd1')
    expect(matching.cancelMatching).toHaveBeenCalledWith('d1')
    expect(r).toEqual({ id: 'd1', status: 'COURIER_HEADING_TO_STORE' })
  })
})

describe('CouriersService.returnDelivery', () => {
  it('status não devolvível (já coletou) → BadRequest', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue({ id: 'd1', courierId: 'c1', orderId: 'o1', status: 'PICKED_UP' })
    await expect(svc.returnDelivery('u1', 'd1')).rejects.toBeInstanceOf(BadRequestException)
  })
  it('devolução atômica perdida (status mudou) → Conflict', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue({ id: 'd1', courierId: 'c1', orderId: 'o1', status: 'COURIER_AT_STORE' })
    prisma.delivery.updateMany.mockResolvedValue({ count: 0 })
    await expect(svc.returnDelivery('u1', 'd1')).rejects.toBeInstanceOf(ConflictException)
  })
  it('caminho feliz: updateMany com guarda de status + evict + re-match', async () => {
    const { svc, prisma, gateway, matching } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue({ id: 'd1', courierId: 'c1', orderId: 'o1', status: 'COURIER_AT_STORE' })
    prisma.delivery.updateMany.mockResolvedValue({ count: 1 })
    prisma.order.findUnique.mockResolvedValue({ store: { lat: -12.7, lng: -60.1 } })
    prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'SEARCHING_COURIER' })
    await svc.returnDelivery('u1', 'd1')
    expect(prisma.delivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'd1', courierId: 'c1', status: { in: ['COURIER_HEADING_TO_STORE', 'COURIER_AT_STORE'] } }) }),
    )
    expect(gateway.evictUserFromOrder).toHaveBeenCalledWith('o1', 'u1')
    expect(matching.startMatching).toHaveBeenCalled()
  })
})

describe('CouriersService.advanceDelivery (código de entrega anti-fraude)', () => {
  // Estado que transiciona para DELIVERED (onde o código é exigido) agora é
  // HEADING_TO_CLIENT — PICKED_UP passou a ir para HEADING_TO_CLIENT ("saí para entrega").
  function headingToClient(deliveryCode: string | null) {
    return {
      id: 'd1', courierId: 'c1', status: 'HEADING_TO_CLIENT',
      orderId: 'o1', order: { deliveryCode, address: { lat: null, lng: null } },
    }
  }
  it('transição inválida (status final) → BadRequest', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue({ id: 'd1', courierId: 'c1', status: 'DELIVERED', orderId: 'o1', order: {} })
    await expect(svc.advanceDelivery('u1', 'd1')).rejects.toBeInstanceOf(BadRequestException)
  })
  it('finalizar sem código → pede o código', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue(headingToClient('123456'))
    await expect(svc.advanceDelivery('u1', 'd1', undefined, undefined)).rejects.toThrow('Informe o código')
    expect(prisma.order.updateMany).not.toHaveBeenCalled()
  })
  it('código errado → incrementa tentativa ATOMICAMENTE (lt:5) e recusa', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue(headingToClient('123456'))
    prisma.order.updateMany.mockResolvedValue({ count: 1 })
    prisma.order.findUnique.mockResolvedValue({ deliveryCodeAttempts: 1 })
    await expect(svc.advanceDelivery('u1', 'd1', undefined, '000000')).rejects.toThrow('incorreto')
    expect(prisma.order.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'o1', deliveryCodeAttempts: { lt: 5 } }, data: { deliveryCodeAttempts: { increment: 1 } } }),
    )
  })
  it('lockout: já estourou 5 tentativas (updateMany count=0) → bloqueia', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.findFirst.mockResolvedValue(headingToClient('123456'))
    prisma.order.updateMany.mockResolvedValue({ count: 0 })
    await expect(svc.advanceDelivery('u1', 'd1', undefined, '000000')).rejects.toThrow('Muitas tentativas')
  })
})

describe('CouriersService.getStats (ganho do dia)', () => {
  it('conta só entregas de pedido PAGO', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1', rating: 4.8 })
    prisma.delivery.findMany.mockResolvedValue([{ courierFee: 6 }, { courierFee: 4 }])
    const r = await svc.getStats('u1')
    expect(prisma.delivery.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ status: 'DELIVERED', order: { payment: { status: 'PAID' } } }) }),
    )
    expect(r).toEqual({ todayCount: 2, todayEarnings: 10, rating: 4.8 })
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Bateria do fluxo de corrida: máquina de estados, cerca geográfica, créditos
// e recusa. Cobre o passo "Saí para entrega" (PICKED_UP → HEADING_TO_CLIENT).
// ─────────────────────────────────────────────────────────────────────────────

/** Entrega mockada num dado status, com tudo que advanceDelivery acessa. */
function deliveryAt(status: string, over: any = {}) {
  // `order` sai do spread geral pra não sobrescrever a mesclagem abaixo.
  const { order: orderOver, ...rest } = over
  return {
    id: 'd1', courierId: 'c1', orderId: 'o1', status, courierFee: 8,
    ...rest,
    order: {
      deliveryCode: '123456',
      address: { lat: null, lng: null },
      user: { id: 'u-cli', pushToken: 'tok-cli' },
      store: { user: { id: 'u-loja', pushToken: 'tok-loja' } },
      ...(orderOver ?? {}),
    },
  }
}

/** Mock do pedido que serve aos 3 pontos que leem order.findUnique no advance. */
const FULL_ORDER = {
  deliveryCodeAttempts: 0,
  subtotal: 100, couponDiscount: 0, promoDiscount: 0, storeId: 's1',
  paidViaSplit: false, freeShipping: false, deliveryFee: 10,
  payment: { status: 'PAID' },
  userId: 'u-cli',
}

describe('CouriersService.advanceDelivery (máquina de estados)', () => {
  function setup(status: string, over: any = {}) {
    const ctx = makeService(over)
    ctx.prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    ctx.prisma.delivery.findFirst.mockResolvedValue(deliveryAt(status, over.delivery ?? {}))
    ctx.prisma.delivery.updateMany.mockResolvedValue({ count: 1 })
    ctx.prisma.order.findUnique.mockResolvedValue(FULL_ORDER)
    return ctx
  }

  it('"Saí para entrega": PICKED_UP → HEADING_TO_CLIENT SEM exigir código', async () => {
    const { svc, prisma } = setup('PICKED_UP')
    prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'HEADING_TO_CLIENT' })
    const r = await svc.advanceDelivery('u1', 'd1') // sem código de propósito
    expect(prisma.delivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'HEADING_TO_CLIENT' }) }),
    )
    expect(r).toEqual({ id: 'd1', status: 'HEADING_TO_CLIENT' })
  })

  it('atribuição manual: COURIER_ASSIGNED → COURIER_HEADING_TO_STORE', async () => {
    const { svc, prisma } = setup('COURIER_ASSIGNED')
    prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'COURIER_HEADING_TO_STORE' })
    await svc.advanceDelivery('u1', 'd1')
    expect(prisma.delivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'COURIER_HEADING_TO_STORE' }) }),
    )
  })

  it('COURIER_AT_STORE → PICKED_UP grava pickedUpAt e avisa a loja', async () => {
    const { svc, prisma, push } = setup('COURIER_AT_STORE')
    prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'PICKED_UP' })
    await svc.advanceDelivery('u1', 'd1')
    expect(prisma.delivery.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'PICKED_UP', pickedUpAt: expect.any(Date) }) }),
    )
    // cliente + loja recebem push nesta etapa
    expect(push.send).toHaveBeenCalledWith('tok-loja', expect.stringContaining('coletado'), expect.any(String), expect.any(Object))
  })

  it('avanço concorrente perdido (claim=0) → Conflict', async () => {
    const { svc, prisma } = setup('PICKED_UP')
    prisma.delivery.updateMany.mockResolvedValue({ count: 0 })
    await expect(svc.advanceDelivery('u1', 'd1')).rejects.toBeInstanceOf(ConflictException)
  })
})

describe('CouriersService.advanceDelivery (cerca geográfica)', () => {
  // Endereço do cliente em Vilhena; cerca padrão = 300m.
  const ADDR = { lat: -12.7406, lng: -60.1457 }
  function setupGeo(over: any = {}) {
    const ctx = makeService(over)
    ctx.prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    ctx.prisma.delivery.findFirst.mockResolvedValue(deliveryAt('HEADING_TO_CLIENT', { order: { address: ADDR } }))
    ctx.prisma.delivery.updateMany.mockResolvedValue({ count: 1 })
    ctx.prisma.order.findUnique.mockResolvedValue(FULL_ORDER)
    ctx.prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'DELIVERED' })
    return ctx
  }

  it('sem GPS → exige localização (não finaliza)', async () => {
    const { svc } = setupGeo()
    await expect(svc.advanceDelivery('u1', 'd1', undefined, '123456')).rejects.toThrow('Ative a localização')
  })

  it('longe do endereço → recusa e manda se aproximar', async () => {
    const { svc } = setupGeo()
    // ~2km ao norte do endereço
    await expect(svc.advanceDelivery('u1', 'd1', undefined, '123456', -12.7226, -60.1457))
      .rejects.toThrow('Aproxime-se')
  })

  it('dentro da cerca → finaliza a entrega', async () => {
    const { svc, prisma } = setupGeo()
    await svc.advanceDelivery('u1', 'd1', undefined, '123456', ADDR.lat, ADDR.lng)
    expect(prisma.$transaction).toHaveBeenCalled()
  })

  it('cerca desativada (0) → finaliza mesmo sem GPS', async () => {
    const { svc, prisma } = setupGeo({ config: { get: jest.fn().mockReturnValue('0') } })
    await svc.advanceDelivery('u1', 'd1', undefined, '123456')
    expect(prisma.$transaction).toHaveBeenCalled()
  })
})

describe('CouriersService.advanceDelivery (dinheiro na entrega)', () => {
  function setupPaid(paymentStatus: string, over: any = {}) {
    const ctx = makeService(over)
    ctx.prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    // Sem coords no endereço → cerca não se aplica; foco é o dinheiro.
    ctx.prisma.delivery.findFirst.mockResolvedValue(deliveryAt('HEADING_TO_CLIENT'))
    ctx.prisma.delivery.updateMany.mockResolvedValue({ count: 1 })
    ctx.prisma.order.findUnique.mockResolvedValue({ ...FULL_ORDER, payment: { status: paymentStatus } })
    ctx.prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'DELIVERED' })
    return ctx
  }

  it('pedido PAGO → credita entregador E loja, e marca o pedido ENTREGUE', async () => {
    const { svc, tx } = setupPaid('PAID')
    await svc.advanceDelivery('u1', 'd1', undefined, '123456')
    expect(tx.order.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'DELIVERED' } }),
    )
    // carteira do entregador (taxa 8) e da loja (subtotal 100, comissão 0)
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId_ownerType: { ownerId: 'c1', ownerType: 'COURIER' } } }),
    )
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId_ownerType: { ownerId: 's1', ownerType: 'STORE' } } }),
    )
    expect(tx.wallet.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { balance: { increment: 8 } } }),
    )
    expect(tx.wallet.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { balance: { increment: 100 } } }),
    )
  })

  it('pedido NÃO pago → entrega é registrada mas NINGUÉM é creditado', async () => {
    const { svc, tx } = setupPaid('PENDING')
    await svc.advanceDelivery('u1', 'd1', undefined, '123456')
    expect(tx.order.update).toHaveBeenCalled()
    expect(tx.wallet.upsert).not.toHaveBeenCalled()
    expect(tx.transaction.create).not.toHaveBeenCalled()
  })

  it('loja paga via split → credita SÓ o entregador (não paga a loja 2x)', async () => {
    const ctx = makeService()
    ctx.prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    ctx.prisma.delivery.findFirst.mockResolvedValue(deliveryAt('HEADING_TO_CLIENT'))
    ctx.prisma.delivery.updateMany.mockResolvedValue({ count: 1 })
    ctx.prisma.order.findUnique.mockResolvedValue({ ...FULL_ORDER, paidViaSplit: true })
    ctx.prisma.delivery.findUnique.mockResolvedValue({ id: 'd1', status: 'DELIVERED' })
    await ctx.svc.advanceDelivery('u1', 'd1', undefined, '123456')
    expect(ctx.tx.wallet.upsert).toHaveBeenCalledTimes(1)
    expect(ctx.tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { ownerId_ownerType: { ownerId: 'c1', ownerType: 'COURIER' } } }),
    )
  })
})

describe('CouriersService.refuseDelivery', () => {
  it('registra a recusa só se a corrida ainda procura entregador e ele não recusou antes', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue({ id: 'c1' })
    prisma.delivery.updateMany.mockResolvedValue({ count: 1 })
    const r = await svc.refuseDelivery('u1', 'd1')
    expect(prisma.delivery.updateMany).toHaveBeenCalledWith({
      where: { id: 'd1', status: 'SEARCHING_COURIER', NOT: { refusedCourierIds: { has: 'c1' } } },
      data: { refusedCourierIds: { push: 'c1' } },
    })
    expect(r).toEqual({ refused: true })
  })

  it('entregador inexistente → NotFound', async () => {
    const { svc, prisma } = makeService()
    prisma.courier.findUnique.mockResolvedValue(null)
    await expect(svc.refuseDelivery('u1', 'd1')).rejects.toBeInstanceOf(NotFoundException)
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// Reconciliação de saques travados: o desfecho vem do webhook do Asaas; se ele
// falhar, o saque fica PROCESSING pra sempre com o dinheiro já debitado.
// ─────────────────────────────────────────────────────────────────────────────
describe('CouriersService.reconcileStuckTransfers', () => {
  const travado = (over: any = {}) => ({
    id: 'w1', ownerId: 'c1', ownerType: 'COURIER', courierId: 'c1',
    amount: 50, status: 'PROCESSING', asaasTransferId: 'tr1',
    createdAt: new Date(Date.now() - 60 * 60_000),
    ...over,
  })

  it('Asaas desligado → nem consulta (sem key nao da pra reconciliar)', async () => {
    const { svc, prisma } = makeService({ asaas: { enabled: false } })
    await svc.reconcileStuckTransfers()
    expect(prisma.withdrawal.findMany).not.toHaveBeenCalled()
  })

  it('so olha PROCESSING antigos que chegaram a ser enviados', async () => {
    const { svc, prisma } = makeService({ asaas: { enabled: true } })
    await svc.reconcileStuckTransfers()
    expect(prisma.withdrawal.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: 'PROCESSING',
          asaasTransferId: { not: null },
          createdAt: expect.objectContaining({ lt: expect.any(Date) }),
        }),
      }),
    )
  })

  it('Asaas diz DONE → fecha como DONE e NAO credita nada', async () => {
    const { svc, prisma, wallet } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockResolvedValue({ status: 'DONE' }) },
    })
    prisma.withdrawal.findMany.mockResolvedValue([travado()])
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 1 })

    await svc.reconcileStuckTransfers()

    expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'w1', status: 'PROCESSING' }, data: { status: 'DONE' } }),
    )
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('Asaas diz FAILED → fecha como FAILED e ESTORNA a carteira', async () => {
    const { svc, prisma, wallet } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockResolvedValue({ status: 'FAILED' }) },
    })
    prisma.withdrawal.findMany.mockResolvedValue([travado()])
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 1 })

    await svc.reconcileStuckTransfers()

    expect(prisma.withdrawal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED' }) }),
    )
    expect(wallet.credit).toHaveBeenCalledWith('c1', 'COURIER', 50,
      'Estorno de saque não concluído', 'estorno-saque-w1')
  })

  it.each(['PENDING', 'BANK_PROCESSING'])('Asaas diz %s → ainda em transito, nao mexe', async (status) => {
    const { svc, prisma, wallet } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockResolvedValue({ status }) },
    })
    prisma.withdrawal.findMany.mockResolvedValue([travado()])
    await svc.reconcileStuckTransfers()
    expect(prisma.withdrawal.updateMany).not.toHaveBeenCalled()
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('o webhook ja fechou antes (claim count=0) → NAO estorna de novo', async () => {
    const { svc, prisma, wallet } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockResolvedValue({ status: 'CANCELLED' }) },
    })
    prisma.withdrawal.findMany.mockResolvedValue([travado()])
    prisma.withdrawal.updateMany.mockResolvedValue({ count: 0 })
    await svc.reconcileStuckTransfers()
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('Asaas fora do ar → nao estorna no escuro (tenta na proxima rodada)', async () => {
    const { svc, prisma, wallet } = makeService({
      asaas: { enabled: true, getTransfer: jest.fn().mockRejectedValue(new Error('timeout')) },
    })
    prisma.withdrawal.findMany.mockResolvedValue([travado()])
    await svc.reconcileStuckTransfers()
    expect(prisma.withdrawal.updateMany).not.toHaveBeenCalled()
    expect(wallet.credit).not.toHaveBeenCalled()
  })

  it('saque PENDING antigo (nunca enviado) aparece no log de alerta', async () => {
    const { svc, prisma } = makeService({ asaas: { enabled: true } })
    prisma.withdrawal.count.mockResolvedValue(3)
    const warn = jest.spyOn((svc as any).logger, 'warn').mockImplementation(() => {})
    await svc.reconcileStuckTransfers()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('3 saque(s) PENDING'))
    warn.mockRestore()
  })
})
