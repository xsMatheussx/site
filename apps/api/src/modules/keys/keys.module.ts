import { Global, Module } from '@nestjs/common';
import { KeysController, ProductKeysController } from './keys.controller';
import { KeysService } from './keys.service';

// Global como Billing/Organizations: checkout e pagamentos reservam,
// entregam e revertem keys dentro das próprias transações.
@Global()
@Module({
  controllers: [ProductKeysController, KeysController],
  providers: [KeysService],
  exports: [KeysService],
})
export class KeysModule {}
