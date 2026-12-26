import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { KeysService } from './keys.service';
import { ImportKeysDto, ListKeysQueryDto } from './dto/keys.dto';

/** Estoque de keys do produtor (tenant) — nunca devolve valor de key. */
@Controller('products/:productId/keys')
export class ProductKeysController {
  constructor(private readonly keys: KeysService) {}

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('stock')
  stock(@Req() req: any, @Param('productId') productId: string) {
    return this.keys.stock(req.user.id, req.user.roles, productId);
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get()
  list(@Req() req: any, @Param('productId') productId: string, @Query() query: ListKeysQueryDto) {
    return this.keys.listUnits(req.user.id, req.user.roles, productId, query);
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Post('import')
  import(@Req() req: any, @Param('productId') productId: string, @Body() dto: ImportKeysDto) {
    return this.keys.importKeys(req.user.id, req.user.roles, productId, dto);
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Post(':keyUnitId/revoke')
  revoke(
    @Req() req: any,
    @Param('productId') productId: string,
    @Param('keyUnitId') keyUnitId: string,
  ) {
    return this.keys.revokeUnit(req.user.id, req.user.roles, productId, keyUnitId);
  }
}

/** Biblioteca de keys do comprador: mascarada; reveal só do dono. */
@Controller('keys')
export class KeysController {
  constructor(private readonly keys: KeysService) {}

  @Get('library')
  library(@Req() req: any) {
    return this.keys.library(req.user.id);
  }

  @Post('library/:deliveryId/reveal')
  reveal(@Req() req: any, @Param('deliveryId') deliveryId: string) {
    return this.keys.reveal(req.user.id, deliveryId);
  }
}
