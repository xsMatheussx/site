import { Controller, Get, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { Roles } from '../../common/decorators/roles.decorator';
import { DashboardsService } from './dashboards.service';

export class DashboardQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days = 30;
  @IsOptional() @IsString() @Length(1, 64) organizationId?: string;
}

@Controller('dashboards')
export class DashboardsController {
  constructor(private dashboards: DashboardsService) {}

  @Roles(UserRole.BUYER, UserRole.AFFILIATE, UserRole.PRODUCER, UserRole.ADMIN)
  @Get('producer')
  producer(@Req() req: any, @Query() query: DashboardQueryDto) {
    return this.dashboards.producer(req.user.id, req.user.roles, query.days, query.organizationId);
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('producer/orders')
  producerOrders(@Req() req: any) {
    return this.dashboards.producerOrders(req.user.id, req.user.roles);
  }

  @Roles(UserRole.BUYER, UserRole.AFFILIATE, UserRole.PRODUCER, UserRole.ADMIN)
  @Get('affiliate')
  affiliate(@Req() req: any, @Query() query: DashboardQueryDto) {
    return this.dashboards.affiliate(req.user.id, query.days);
  }

  @Roles(UserRole.ADMIN)
  @Get('admin')
  admin(@Req() req: any, @Query() query: DashboardQueryDto) {
    return this.dashboards.admin(req.user.roles, query.days);
  }
}
