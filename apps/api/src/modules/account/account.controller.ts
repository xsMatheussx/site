import { BadRequestException, Body, Controller, Delete, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import * as argon2 from 'argon2';
import { Public } from '../../common/decorators/public.decorator';
import { AccountService } from './account.service';
import {
  ChangePasswordDto, ConfirmEmailChangeDto, DeleteAccountDto, RequestEmailChangeDto,
  ExportDataDto, MarketingConsentDto,
  TwoFactorCodeDto, TwoFactorDisableDto, TwoFactorSetupDto, UpdateProfileDto,
} from './dto/account.dto';
import { ListQueryDto } from '../../common/pagination';

type AuthedRequest = { user: { id: string } };

@Controller('account')
export class AccountController {
  constructor(private service: AccountService) {}

  @Public() @Post('password-reset/request')
  request(@Body() b: any) {
    return this.service.requestPasswordReset(String(b.email || '').toLowerCase());
  }

  @Public() @Post('password-reset/confirm')
  async confirm(@Body() b: any) {
    return this.service.reset(b.token, await argon2.hash(b.password, { type: argon2.argon2id }));
  }

  @Public() @Post('verify-email')
  verify(@Body() b: any) {
    return this.service.verifyEmail(b.token);
  }

  @Get('me')
  me(@Req() req: AuthedRequest) {
    return this.service.me(req.user.id);
  }

  @Patch('profile')
  updateProfile(@Req() req: AuthedRequest, @Body() dto: UpdateProfileDto) {
    return this.service.updateProfile(req.user.id, dto);
  }

  // Dados de recebimento (CPF/CNPJ, endereço, chave Pix): exigidos
  // para produtor/afiliado sacar. Documento volta mascarado.
  @Get('payout-data')
  payoutData(@Req() req: AuthedRequest) {
    return this.service.payoutData(req.user.id);
  }

  @Patch('payout-data')
  updatePayoutData(@Req() req: AuthedRequest, @Body() dto: Record<string, unknown>) {
    return this.service.updatePayoutData(req.user.id, dto ?? {});
  }

  @HttpCode(HttpStatus.OK) @Post('change-password')
  changePassword(@Req() req: AuthedRequest, @Body() dto: ChangePasswordDto) {
    return this.service.changePassword(req.user.id, dto.currentPassword, dto.newPassword);
  }

  @HttpCode(HttpStatus.OK) @Post('verify-email/resend')
  resendVerification(@Req() req: AuthedRequest) {
    return this.service.resendEmailVerification(req.user.id);
  }

  @Get('sessions')
  sessions(@Req() req: AuthedRequest) {
    return this.service.sessions(req.user.id);
  }

  @HttpCode(HttpStatus.OK) @Post('sessions/revoke-all')
  revokeAllSessions(@Req() req: AuthedRequest) {
    return this.service.revokeAllSessions(req.user.id);
  }

  @Get('payments')
  payments(@Req() req: AuthedRequest, @Query() query: ListQueryDto) {
    return this.service.payments(req.user.id, query);
  }

  @HttpCode(HttpStatus.OK) @Post('email-change/request')
  requestEmailChange(@Req() req: AuthedRequest, @Body() dto: RequestEmailChangeDto) {
    return this.service.requestEmailChange(req.user.id, dto.newEmail, dto.currentPassword);
  }

  @Public() @HttpCode(HttpStatus.OK) @Post('email-change/confirm')
  confirmEmailChange(@Body() dto: ConfirmEmailChangeDto) {
    return this.service.confirmEmailChange(dto.token);
  }

  @HttpCode(HttpStatus.OK) @Post('delete')
  deleteAccount(@Req() req: AuthedRequest, @Body() dto: DeleteAccountDto) {
    if (dto.confirm !== 'EXCLUIR') {
      throw new BadRequestException('Digite EXCLUIR para confirmar a exclusão da conta.');
    }
    return this.service.deleteAccount(req.user.id, dto.currentPassword);
  }


  @Get('consents')
  consents(@Req() req: AuthedRequest) {
    return this.service.consents(req.user.id);
  }

  @HttpCode(HttpStatus.OK) @Post('consents/marketing')
  setMarketingConsent(@Req() req: AuthedRequest, @Body() dto: MarketingConsentDto) {
    return this.service.setMarketingConsent(req.user.id, dto.granted);
  }

  // LGPD: exportar os próprios dados (exige senha atual).
  @HttpCode(HttpStatus.OK) @Post('export')
  async exportData(@Req() req: AuthedRequest, @Body() dto: ExportDataDto, @Res() res: Response) {
    const data = await this.service.exportMyData(req.user.id, dto.currentPassword);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tz-meus-dados.json"');
    res.send(JSON.stringify(data, null, 2));
  }

  @HttpCode(HttpStatus.OK) @Post('export.csv')
  async exportDataCsv(@Req() req: AuthedRequest, @Body() dto: ExportDataDto, @Res() res: Response) {
    const csv = await this.service.exportMyDataCsv(req.user.id, dto.currentPassword);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="tz-meus-dados.csv"');
    res.send(csv);
  }

  @Get('2fa/status')
  twoFactorStatus(@Req() req: AuthedRequest) {
    return this.service.twoFactorStatus(req.user.id);
  }

  @HttpCode(HttpStatus.OK) @Post('2fa/setup')
  setupTwoFactor(@Req() req: AuthedRequest, @Body() dto: TwoFactorSetupDto) {
    return this.service.setupTwoFactor(req.user.id, dto.currentPassword);
  }

  @HttpCode(HttpStatus.OK) @Post('2fa/enable')
  enableTwoFactor(@Req() req: AuthedRequest, @Body() dto: TwoFactorCodeDto) {
    return this.service.enableTwoFactor(req.user.id, dto.code);
  }

  @HttpCode(HttpStatus.OK) @Post('2fa/disable')
  disableTwoFactor(@Req() req: AuthedRequest, @Body() dto: TwoFactorDisableDto) {
    return this.service.disableTwoFactor(req.user.id, dto.currentPassword, dto.code);
  }

  @Delete('sessions/:id')
  revokeSession(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.service.revokeSession(req.user.id, id);
  }
}
