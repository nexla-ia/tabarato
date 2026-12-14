import { Controller, Get } from '@nestjs/common'

/** GET /api/version — qual commit está no ar (o Railway injeta RAILWAY_GIT_COMMIT_SHA). Serve pra conferir se o deploy subiu. */
@Controller('version')
export class VersionController {
  @Get()
  version() {
    return { commit: (process.env.RAILWAY_GIT_COMMIT_SHA ?? 'local').slice(0, 7) }
  }
}
