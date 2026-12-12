import { Module } from '@nestjs/common';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';
import { OffersModule } from '../offers/offers.module';
import { StorageModule } from '../storage/storage.module';
import { EngagementModule } from '../engagement/engagement.module';

@Module({ imports: [OffersModule, StorageModule, EngagementModule], controllers: [ProductsController], providers: [ProductsService], exports: [ProductsService] })
export class ProductsModule {}
