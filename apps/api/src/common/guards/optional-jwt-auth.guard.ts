import { ExecutionContext, Injectable } from '@nestjs/common'
import { AuthGuard } from '@nestjs/passport'

/**
 * Login opcional: rota pública que, se vier token válido, preenche `req.user`.
 * Sem token (ou token inválido) segue como visitante — nunca barra.
 * Usada nas listas da vitrine para reconhecer a conta de demonstração.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    try {
      await super.canActivate(context)
    } catch {
      // visitante: segue sem usuário
    }
    return true
  }

  handleRequest<TUser = any>(_err: unknown, user: TUser): TUser {
    return (user || undefined) as TUser
  }
}
