import { CallHandler, ExecutionContext, ForbiddenException, Injectable, NestInterceptor } from '@nestjs/common'
import { Observable } from 'rxjs'

/**
 * Contas de demonstração (revisão da Google Play / App Store) navegam pelo app
 * inteiro, mas não movimentam dinheiro nem se auto-destroem: o revisor não pode
 * gerar cobrança real, abrir conta no Asaas, sacar, nem excluir/trocar a senha
 * da conta que usamos para a revisão.
 */
export const ROTAS_BLOQUEADAS_DEMO: { metodo: string; caminho: RegExp }[] = [
  { metodo: 'POST', caminho: /^\/orders\/?$/ },
  { metodo: 'POST', caminho: /^\/ads\/?$/ },
  { metodo: 'POST', caminho: /^\/ads\/mine\/[^/]+\/pay\/?$/ },
  { metodo: 'POST', caminho: /^\/stores\/my\/wallet\/withdraw\/?$/ },
  { metodo: 'POST', caminho: /^\/couriers\/me\/wallet\/withdraw\/?$/ },
  { metodo: 'POST', caminho: /^\/stores\/my\/asaas\/onboard\/?$/ },
  { metodo: '*', caminho: /^\/(stores|couriers)\/mp\// },
  { metodo: 'DELETE', caminho: /^\/users\/me\/?$/ },
  { metodo: 'PATCH', caminho: /^\/users\/me\/password\/?$/ },
]

export function demoBloqueia(metodo: string, url: string): boolean {
  const caminho = url.split('?')[0].replace(/^\/api(?=\/)/, '')
  return ROTAS_BLOQUEADAS_DEMO.some(
    (r) => (r.metodo === '*' ? metodo !== 'GET' : r.metodo === metodo) && r.caminho.test(caminho),
  )
}

@Injectable()
export class DemoInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle()
    const req = context.switchToHttp().getRequest()
    if (req?.user?.isDemo && demoBloqueia(req.method, req.originalUrl ?? req.url ?? '')) {
      throw new ForbiddenException(
        'Conta de demonstração: pagamentos, saques e alterações da conta estão desativados.',
      )
    }
    return next.handle()
  }
}
