import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { ListQueryDto } from '../../common/pagination';
import { ProducerPayoutsService } from './producer-payouts.service';

@Controller('producer')
export class ProducerPayoutsController {
  constructor(private s: ProducerPayoutsService) {}

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('balance')
  balance(@Req() r: any) {
    return this.s.balance(r.user.id, r.user.roles);
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Post('payouts')
  requestPayout(@Req() r: any, @Body() b: any) {
    return this.s.requestPayout(
      r.user.id,
      r.user.roles,
      typeof b?.pixKey === 'string' ? b.pixKey.slice(0, 200) : undefined,
      typeof b?.amount === 'number' ? b.amount : undefined,
    );
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('payouts')
  payouts(@Req() r: any, @Query() query: ListQueryDto) {
    return this.s.myPayouts(r.user.id, r.user.roles, query);
  }
}
