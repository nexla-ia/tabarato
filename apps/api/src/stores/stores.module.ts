import { Module } from '@nestjs/common'
import { StoresController } from './stores.controller'
import { StoresService } from './stores.service'
import { WalletModule } from '../wallet/wallet.module'
import { PaymentsModule } from '../payments/payments.module'
import { NotificationsModule } from '../notifications/notifications.module'
import { AsaasVerificationService } from './asaas-verification.service'
import { PushService } from '../common/push.service'

@Module({
  imports: [WalletModule, PaymentsModule, NotificationsModule],
  controllers: [StoresController],
  providers: [StoresService, AsaasVerificationService, PushService],
  exports: [StoresService],
})
export class StoresModule {}
