import { Body, Controller, Get, Post, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { AnalyticsService } from './analytics.service';

/** Só os campos abaixo são aceitos; qualquer outro é recusado (400). */
export class VisitorEventDto {
  @IsBoolean() consent!: boolean;
  @IsString() @MaxLength(30) type!: string;
  @IsString() @MaxLength(200) path!: string;
  @IsString() @MaxLength(80) visitorId!: string;
  @IsOptional() @IsString() @MaxLength(120) productSlug?: string;
  @IsOptional() @IsString() @MaxLength(120) referrerHost?: string;
  @IsOptional() @IsString() @MaxLength(80) utmSource?: string;
  @IsOptional() @IsString() @MaxLength(80) utmMedium?: string;
  @IsOptional() @IsString() @MaxLength(80) utmCampaign?: string;
  @IsOptional() @IsString() @MaxLength(20) device?: string;
  @IsOptional() @IsString() @MaxLength(40) consentVersion?: string;
}

@Controller()
export class AnalyticsController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Public()
  @Post('analytics/events')
  record(@Body() dto: VisitorEventDto, @Req() req: any) {
    return this.analytics.record(dto, {
      ip: req.ip,
      userAgent: req.headers?.['user-agent'],
    });
  }

  @Roles(UserRole.ADMIN)
  @Get('admin/analytics')
  summary(@Query('days') days?: string) {
    return this.analytics.summary(days ? Number(days) : undefined);
  }
}
