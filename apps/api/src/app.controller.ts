import { Controller, Get } from '@nestjs/common';
import { AppService } from './app.service';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get()
  getHello(): string {
    return this.appService.getHello();
  }

  /** Qual commit está no ar (o Railway injeta RAILWAY_GIT_COMMIT_SHA). Serve pra conferir se o deploy subiu. */
  @Get('version')
  version() {
    return { commit: (process.env.RAILWAY_GIT_COMMIT_SHA ?? 'local').slice(0, 7) }
  }
}
