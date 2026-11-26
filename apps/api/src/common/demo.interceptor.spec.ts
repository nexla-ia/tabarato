import { ForbiddenException } from '@nestjs/common'
import { of } from 'rxjs'
import { DemoInterceptor, demoBloqueia } from './demo.interceptor'

function contexto(user: any, method: string, url: string): any {
  return {
    getType: () => 'http',
    switchToHttp: () => ({ getRequest: () => ({ user, method, originalUrl: url }) }),
  }
}

describe('DemoInterceptor', () => {
  const interceptor = new DemoInterceptor()
  const next = { handle: () => of('ok') }

  it('conta demo não fecha pedido', () => {
    expect(() => interceptor.intercept(contexto({ isDemo: true }, 'POST', '/api/orders'), next))
      .toThrow(ForbiddenException)
  })

  it('conta normal fecha pedido', () => {
    expect(() => interceptor.intercept(contexto({ isDemo: false }, 'POST', '/api/orders'), next)).not.toThrow()
  })

  it('visitante (sem login) passa', () => {
    expect(() => interceptor.intercept(contexto(undefined, 'POST', '/api/orders'), next)).not.toThrow()
  })

  it('conta demo navega: listas e detalhes continuam liberados', () => {
    expect(demoBloqueia('GET', '/api/orders')).toBe(false)
    expect(demoBloqueia('GET', '/api/stores/my/wallet')).toBe(false)
    expect(demoBloqueia('PATCH', '/api/users/me')).toBe(false)
    expect(demoBloqueia('POST', '/api/products')).toBe(false)
  })

  it.each([
    ['POST', '/api/orders?x=1'],
    ['POST', '/api/ads'],
    ['POST', '/api/ads/mine/abc/pay'],
    ['POST', '/api/stores/my/wallet/withdraw'],
    ['POST', '/api/couriers/me/wallet/withdraw'],
    ['POST', '/api/stores/my/asaas/onboard'],
    ['POST', '/api/stores/mp/connect'],
    ['DELETE', '/api/users/me'],
    ['PATCH', '/api/users/me/password'],
  ])('bloqueia %s %s para conta demo', (metodo, url) => {
    expect(demoBloqueia(metodo, url)).toBe(true)
  })
})
