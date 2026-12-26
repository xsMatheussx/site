import { Global, Module } from '@nestjs/common';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';

// Global como Database/Mail: o escopo de tenant é usado por produtos,
// ofertas, cupons, afiliados e usuários sem wiring repetido.
@Global()
@Module({
  controllers: [OrganizationsController],
  providers: [OrganizationsService],
  exports: [OrganizationsService],
})
export class OrganizationsModule {}
