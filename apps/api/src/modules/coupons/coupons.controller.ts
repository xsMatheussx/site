import { Body, Controller, Get, Param, Patch, Post, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { CouponsService } from './coupons.service';
import { CreateCouponDto } from './dto/create-coupon.dto';
import { UpdateCouponDto } from './dto/update-coupon.dto';

@Controller()
@Roles(UserRole.PRODUCER, UserRole.ADMIN)
export class CouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get('products/:productId/coupons')
  list(@Param('productId') productId: string, @Req() req: any) {
    return this.coupons.list(productId, req.user.id, req.user.roles);
  }

  @Post('products/:productId/coupons')
  create(@Param('productId') productId: string, @Req() req: any, @Body() dto: CreateCouponDto) {
    return this.coupons.create(productId, req.user.id, req.user.roles, dto);
  }

  @Patch('coupons/:id')
  update(@Param('id') id: string, @Req() req: any, @Body() dto: UpdateCouponDto) {
    return this.coupons.update(id, req.user.id, req.user.roles, dto);
  }
}
