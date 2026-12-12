import { Module } from '@nestjs/common';
import { FinanceController } from './finance.controller';
import { StatementController } from './statement.controller';
import { StatementService } from './statement.service';
import { PaymentsModule } from '../payments/payments.module';
import { DatabaseModule } from '../../database/database.module';

@Module({
  imports: [PaymentsModule, DatabaseModule],
  controllers: [FinanceController, StatementController],
  providers: [StatementService],
})
export class FinanceModule {}
