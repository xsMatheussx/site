import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Put, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { AdminService } from './admin.service';
import { ListQueryDto } from '../../common/pagination';
import { AdminMetricsQueryDto } from './dto/admin-metrics-query.dto';

@Controller('admin')
export class AdminController {
  constructor(private s: AdminService) {}
  @Roles(UserRole.ADMIN) @Get('dashboard') dashboard(@Req() r: any) { return this.s.dashboard(r.user.roles); }
  @Roles(UserRole.ADMIN) @Get('metrics') metrics(@Req() r: any, @Query() query: AdminMetricsQueryDto) { return this.s.metrics(r.user.roles, query.days); }
  @Roles(UserRole.ADMIN) @Get('products') products(@Req() r: any, @Query() query: ListQueryDto) { return this.s.products(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('users') users(@Req() r: any, @Query() query: ListQueryDto) { return this.s.users(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('orders') orders(@Req() r: any, @Query() query: ListQueryDto) { return this.s.orders(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('order-bumps') orderBumps(@Req() r: any, @Query() query: ListQueryDto) { return this.s.orderBumps(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('payments') payments(@Req() r: any, @Query() query: ListQueryDto) { return this.s.payments(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('refunds') refunds(@Req() r: any, @Query() query: ListQueryDto) { return this.s.refunds(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('webhooks') webhooks(@Req() r: any, @Query() query: ListQueryDto) { return this.s.webhooks(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('logs') logs(@Req() r: any, @Query() query: ListQueryDto) { return this.s.logs(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @Get('settings') settings(@Req() r: any) { return this.s.getSettings(r.user.roles); }
  @Roles(UserRole.ADMIN) @Put('settings') updateSettings(@Req() r: any, @Body() b: any) { return this.s.updateSettings(r.user.id, r.user.roles, b ?? {}); }
  @Roles(UserRole.ADMIN) @HttpCode(HttpStatus.OK) @Post('commissions/release-due') releaseCommissions(@Req() r: any) { return this.s.releaseCommissions(r.user.roles, r.user.id); }
  @Roles(UserRole.ADMIN) @Get('payouts') payouts(@Req() r: any, @Query() query: ListQueryDto) { return this.s.payouts(r.user.roles, query); }
  @Roles(UserRole.ADMIN) @HttpCode(HttpStatus.OK) @Post('payouts/:id/approve') approvePayout(@Req() r: any, @Param('id') id: string, @Body() b: any) { return this.s.reviewPayout(r.user.id, r.user.roles, id, 'approve', b?.note); }
  @Roles(UserRole.ADMIN) @HttpCode(HttpStatus.OK) @Post('payouts/:id/reject') rejectPayout(@Req() r: any, @Param('id') id: string, @Body() b: any) { return this.s.reviewPayout(r.user.id, r.user.roles, id, 'reject', b?.reason ?? b?.note); }
  @Roles(UserRole.ADMIN) @HttpCode(HttpStatus.OK) @Post('payouts/:id/mark-paid') markPayoutPaid(@Req() r: any, @Param('id') id: string, @Body() b: any) { return this.s.reviewPayout(r.user.id, r.user.roles, id, 'mark-paid', b?.note); }
  @Roles(UserRole.ADMIN) @HttpCode(HttpStatus.OK) @Post('users/:id/suspend') suspendUser(@Req() r: any, @Param('id') id: string, @Body() b: any) { return this.s.suspendUser(r.user.id, r.user.roles, id, typeof b?.reason === 'string' ? b.reason.slice(0, 500) : undefined); }
  @Roles(UserRole.ADMIN) @HttpCode(HttpStatus.OK) @Post('users/:id/reactivate') reactivateUser(@Req() r: any, @Param('id') id: string) { return this.s.reactivateUser(r.user.id, r.user.roles, id); }
}
