import { Global, Module } from '@nestjs/common';
import { JobsService } from './jobs.service';

// Global como Redis/Mail/Billing/Keys: os services com job
// (affiliates, mail, billing, keys) injetam JobsService sem wiring
// repetido. Precisa ser importado no AppModule.
@Global()
@Module({ providers: [JobsService], exports: [JobsService] })
export class JobsModule {}
