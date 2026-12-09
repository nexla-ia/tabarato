import { Body, Controller, Get, Param, Patch, Post, Query, Res, UseGuards, BadRequestException, UploadedFile, UseInterceptors } from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { Throttle } from '@nestjs/throttler'
import { memoryStorage } from 'multer'
import { Response } from 'express'
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard'
import { OptionalJwtAuthGuard } from '../common/guards/optional-jwt-auth.guard'
import { RolesGuard } from '../common/guards/roles.guard'
import { Roles } from '../common/decorators/roles.decorator'
import { CurrentUser } from '../common/decorators/current-user.decorator'
import { StoresService } from './stores.service'
import { CreateStoreDto } from './dto/create-store.dto'
import { UpdateStoreDto } from './dto/update-store.dto'
import { AsaasOnboardDto } from './dto/asaas-onboard.dto'
import { AcceptTermsDto } from './dto/accept-terms.dto'
import { AsaasVerificationService } from './asaas-verification.service'

const DOC_TYPES = ['image/jpeg', 'image/png', 'application/pdf']

@Controller('stores')
export class StoresController {
  constructor(
    private readonly storesService: StoresService,
    private readonly verification: AsaasVerificationService,
  ) {}

  // Login opcional: a conta de demonstração vê a loja de demonstração.
  @UseGuards(OptionalJwtAuthGuard)
  @Get()
  findAll(
    @CurrentUser() user: any,
    @Query('categoryId') categoryId?: string,
    @Query('search') search?: string,
    @Query('userLat') userLat?: string,
    @Query('userLng') userLng?: string,
  ) {
    const lat = userLat ? parseFloat(userLat) : undefined
    const lng = userLng ? parseFloat(userLng) : undefined
    return this.storesService.findAll(categoryId, search, lat, lng, !!user?.isDemo)
  }

  @Get('categories')
  listCategories() {
    return this.storesService.listCategories()
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my')
  getMyStore(@CurrentUser() user: any) {
    return this.storesService.findMyStore(user.sub)
  }

  // Aceite dos Termos do Lojista fora do cadastro — lojas criadas antes de existir
  // registro de aceite, ou quando a versao do texto muda.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post('my/accept-terms')
  acceptTerms(@CurrentUser() user: any, @Body() dto: AcceptTermsDto) {
    return this.storesService.acceptTerms(user.sub, dto.version)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('my')
  update(@CurrentUser() user: any, @Body() dto: UpdateStoreDto) {
    return this.storesService.update(user.sub, dto)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('my/toggle-open')
  toggleOpen(@CurrentUser() user: any) {
    return this.storesService.toggleOpen(user.sub)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('my/toggle-pause')
  togglePause(@CurrentUser() user: any) {
    return this.storesService.togglePause(user.sub)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post('my/categories/:categoryId')
  addCategory(@CurrentUser() user: any, @Param('categoryId') categoryId: string) {
    return this.storesService.addCategory(user.sub, categoryId)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post()
  create(@CurrentUser() user: any, @Body() dto: CreateStoreDto) {
    return this.storesService.create(user.sub, dto)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/wallet')
  getWallet(@CurrentUser() user: any) {
    return this.storesService.findWallet(user.sub)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post('my/wallet/withdraw')
  requestWithdrawal(@CurrentUser() user: any, @Body() body: { amount: number }) {
    if (!body.amount || body.amount <= 0) throw new BadRequestException('Valor inválido para saque.')
    return this.storesService.requestWithdrawal(user.sub, body.amount)
  }

  // Chave PIX de RECEBIMENTO dos saques (repasse). Não é a chave de pagamento do cliente.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Patch('my/pix')
  updatePixKey(@CurrentUser() user: any, @Body() body: { pixKey: string; pixKeyType?: string }) {
    return this.storesService.updatePixKey(user.sub, body.pixKey, body.pixKeyType)
  }

  // Onboarding do split: status + criação da subconta Asaas da loja.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/asaas/status')
  asaasStatus(@CurrentUser() user: any) {
    return this.storesService.asaasStatus(user.sub)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post('my/asaas/onboard')
  asaasOnboard(@CurrentUser() user: any, @Body() dto: AsaasOnboardDto) {
    return this.storesService.createAsaasAccount(user.sub, dto)
  }

  // Verificação da subconta: situação + documentos que o Asaas pede.
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/asaas/verification')
  asaasVerification(@CurrentUser() user: any) {
    return this.verification.verificacao(user.sub)
  }

  // Envio de um documento (repassado direto ao Asaas; não fica guardado aqui).
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Post('my/asaas/documents/:groupId')
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (!DOC_TYPES.includes(file.mimetype)) {
          return cb(new BadRequestException('Formato inválido. Use foto (JPG ou PNG) ou PDF.'), false)
        }
        cb(null, true)
      },
    }),
  )
  asaasDocument(@CurrentUser() user: any, @Param('groupId') groupId: string, @UploadedFile() file: Express.Multer.File) {
    return this.verification.enviarDocumento(user.sub, groupId, file)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/reviews')
  getMyReviews(@CurrentUser() user: any, @Query('page') page?: string) {
    return this.storesService.findMyReviews(user.sub, page ? parseInt(page) : 1)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/analytics')
  getAnalytics(@CurrentUser() user: any, @Query('period') period?: string) {
    const p = period === 'day' || period === 'month' ? period : 'week'
    return this.storesService.getAnalytics(user.sub, p)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/transactions/:txId/receipt')
  async getReceipt(@CurrentUser() user: any, @Param('txId') txId: string, @Res() res: Response) {
    const text = await this.storesService.getTransactionReceipt(user.sub, txId)
    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
    res.send(text)
  }

  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles('STORE_OWNER')
  @Get('my/orders/export')
  async exportOrders(@CurrentUser() user: any, @Res() res: Response) {
    const csv = await this.storesService.exportOrdersCsv(user.sub)
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', 'attachment; filename="pedidos.csv"')
    res.send('﻿' + csv) // BOM for Excel compatibility
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.storesService.findById(id)
  }
}
