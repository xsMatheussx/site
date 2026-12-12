import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ReviewReportReason, ReviewReportStatus, UserRole } from '@prisma/client';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { ListQueryDto } from '../../common/pagination';
import { EngagementService } from './engagement.service';

export class CreateReviewDto {
  @IsInt() @Min(1) @Max(5) rating!: number;
  @IsOptional() @IsString() @Length(0, 1000) comment?: string;
}

export class ProducerReplyDto {
  @IsString() @Length(1, 1000) reply!: string;
}

export class ReportReviewDto {
  @IsOptional() @IsEnum(ReviewReportReason) reason: ReviewReportReason = ReviewReportReason.OUTRO;
  @IsOptional() @IsString() @Length(0, 500) details?: string;
}

export class ResolveReportDto {
  @IsIn(['hide', 'dismiss']) action!: 'hide' | 'dismiss';
}

export class ListReviewsQueryDto extends ListQueryDto {
  @IsOptional() @IsIn(['recent', 'helpful']) sort?: 'recent' | 'helpful';
}

export class SearchProducersQueryDto {
  @IsOptional() @IsString() @Length(0, 80) q?: string;
}

export class ListReportsQueryDto extends ListQueryDto {
  @IsOptional() @IsEnum(ReviewReportStatus) status?: ReviewReportStatus;
}

@Controller()
export class EngagementController {
  constructor(private readonly engagement: EngagementService) {}

  @Public()
  @Get('products/:id/reviews')
  listReviews(@Req() req: any, @Param('id') id: string, @Query() query: ListReviewsQueryDto) {
    return this.engagement.listReviews(id, query, req.user?.id);
  }

  @Post('reviews/:id/helpful')
  addHelpfulVote(@Req() req: any, @Param('id') id: string) {
    return this.engagement.addHelpfulVote(req.user.id, id);
  }

  @Delete('reviews/:id/helpful')
  removeHelpfulVote(@Req() req: any, @Param('id') id: string) {
    return this.engagement.removeHelpfulVote(req.user.id, id);
  }

  @Get('products/:id/reviews/me')
  myReviewStatus(@Req() req: any, @Param('id') id: string) {
    return this.engagement.myReviewStatus(req.user.id, id);
  }

  @Post('products/:id/reviews')
  createReview(@Req() req: any, @Param('id') id: string, @Body() dto: CreateReviewDto) {
    return this.engagement.createReview(req.user.id, id, dto.rating, dto.comment);
  }

  @Patch('products/:id/reviews/me')
  updateMyReview(@Req() req: any, @Param('id') id: string, @Body() dto: CreateReviewDto) {
    return this.engagement.updateMyReview(req.user.id, id, dto.rating, dto.comment);
  }

  @Delete('products/:id/reviews/me')
  deleteMyReview(@Req() req: any, @Param('id') id: string) {
    return this.engagement.deleteMyReview(req.user.id, id);
  }

  @Patch('products/:id/reviews/:reviewId/reply')
  replyAsProducer(@Req() req: any, @Param('id') id: string, @Param('reviewId') reviewId: string, @Body() dto: ProducerReplyDto) {
    return this.engagement.replyAsProducer(req.user.id, id, reviewId, dto.reply);
  }

  @Delete('products/:id/reviews/:reviewId/reply')
  deleteProducerReply(@Req() req: any, @Param('id') id: string, @Param('reviewId') reviewId: string) {
    return this.engagement.deleteProducerReply(req.user.id, id, reviewId);
  }

  @Post('reviews/:id/report')
  reportReview(@Req() req: any, @Param('id') id: string, @Body() dto: ReportReviewDto) {
    return this.engagement.reportReview(req.user.id, id, dto.reason ?? ReviewReportReason.OUTRO, dto.details);
  }

  @Public()
  @Get('producers/search')
  searchProducers(@Query() query: SearchProducersQueryDto) {
    return this.engagement.searchProducers(query.q);
  }

  @Public()
  @Get('producers/:id/public')
  publicProducer(@Req() req: any, @Param('id') id: string) {
    return this.engagement.publicProducer(id, req.user?.id);
  }

  @Get('producers/following')
  listFollowing(@Req() req: any, @Query() query: ListQueryDto) {
    return this.engagement.listFollowing(req.user.id, query);
  }

  @Post('producers/:id/follow')
  followProducer(@Req() req: any, @Param('id') id: string) {
    return this.engagement.followProducer(req.user.id, id);
  }

  @Delete('producers/:id/follow')
  unfollowProducer(@Req() req: any, @Param('id') id: string) {
    return this.engagement.unfollowProducer(req.user.id, id);
  }

  @Roles(UserRole.ADMIN)
  @Get('admin/review-reports')
  adminListReports(@Query() query: ListReportsQueryDto) {
    return this.engagement.adminListReports(query);
  }

  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @Patch('admin/review-reports/:id/resolve')
  resolveReport(@Req() req: any, @Param('id') id: string, @Body() dto: ResolveReportDto) {
    return this.engagement.resolveReport(req.user.id, id, dto.action);
  }

  @Roles(UserRole.ADMIN)
  @Get('admin/reviews')
  adminListReviews(@Query() query: ListQueryDto) {
    return this.engagement.adminListReviews(query);
  }

  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @Patch('admin/reviews/:id/hide')
  hideReview(@Req() req: any, @Param('id') id: string) {
    return this.engagement.setReviewHidden(req.user.id, id, true);
  }

  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @Patch('admin/reviews/:id/unhide')
  unhideReview(@Req() req: any, @Param('id') id: string) {
    return this.engagement.setReviewHidden(req.user.id, id, false);
  }

  @Get('favorites')
  listFavorites(@Req() req: any) {
    return this.engagement.listFavorites(req.user.id);
  }

  @Get('favorites/ids')
  favoriteIds(@Req() req: any) {
    return this.engagement.favoriteIds(req.user.id);
  }

  @Post('favorites/:productId')
  addFavorite(@Req() req: any, @Param('productId') productId: string) {
    return this.engagement.addFavorite(req.user.id, productId);
  }

  @Delete('favorites/:productId')
  removeFavorite(@Req() req: any, @Param('productId') productId: string) {
    return this.engagement.removeFavorite(req.user.id, productId);
  }
}
