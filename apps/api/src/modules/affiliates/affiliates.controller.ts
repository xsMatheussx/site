import { Body, Controller, Get, Param, Post, Query, Req } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { AffiliatesService } from './affiliates.service';
import { ListQueryDto } from '../../common/pagination';
@Controller('affiliates') export class AffiliatesController { constructor(private s:AffiliatesService){}
 @Roles(UserRole.AFFILIATE,UserRole.BUYER,UserRole.PRODUCER,UserRole.ADMIN) @Post('enable') enable(@Req()r:any){return this.s.enable(r.user.id,r.user.roles)}
 @Public() @Get('opportunities') opportunities(@Query()query:ListQueryDto){return this.s.opportunities(query)}
 @Roles(UserRole.PRODUCER,UserRole.ADMIN) @Post('programs/:productId') program(@Param('productId')p:string,@Req()r:any,@Body()b:any){return this.s.createProgram(p,r.user.id,r.user.roles,b.commissionType,b.commissionValue,b.approvalMode,b.rules)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Post('programs/:programId/apply') apply(@Param('programId')p:string,@Req()r:any){return this.s.apply(p,r.user.id,r.user.roles)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Post('programs/:programId/link') link(@Param('programId')p:string,@Req()r:any){return this.s.createLink(p,r.user.id,r.user.roles)}
 @Public() @Post('click') click(@Req()r:any,@Body()b:any){return this.s.registerClick(String(b?.code||''),{ip:String(r.ip||r.headers?.['x-forwarded-for']||'').split(',')[0].trim(),userAgent:String(r.headers?.['user-agent']||'')})}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Get('clicks') clicks(@Req()r:any,@Query()query:ListQueryDto){return this.s.myClicks(r.user.id,r.user.roles,query)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Get('links') links(@Req()r:any,@Query()query:ListQueryDto){return this.s.myLinks(r.user.id,r.user.roles,query)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Get('sales') sales(@Req()r:any,@Query()query:ListQueryDto){return this.s.mySales(r.user.id,r.user.roles,query)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Get('commissions') commissions(@Req()r:any,@Query()query:ListQueryDto){return this.s.myCommissions(r.user.id,r.user.roles,query)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Get('balance') balance(@Req()r:any){return this.s.balance(r.user.id,r.user.roles)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Post('payouts') requestPayout(@Req()r:any,@Body()b:any){return this.s.requestPayout(r.user.id,r.user.roles,typeof b?.pixKey==='string'?b.pixKey.slice(0,200):undefined,typeof b?.amount==='number'?b.amount:undefined)}
 @Roles(UserRole.AFFILIATE,UserRole.ADMIN) @Get('payouts') payouts(@Req()r:any,@Query()query:ListQueryDto){return this.s.myPayouts(r.user.id,r.user.roles,query)}
}
