import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/api/v1/auth',
  maxAge: 30 * 24 * 60 * 60 * 1000,
};

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  private setRefreshCookie(res: Response, refreshToken: string) { res.cookie('tz_refresh', refreshToken, cookieOptions); }
  private clearRefreshCookie(res: Response) { res.clearCookie('tz_refresh', { ...cookieOptions, maxAge: undefined }); }

  @Public()
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.register(dto.email, dto.password, dto.name, {
      marketingConsent: dto.marketingConsent,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    this.setRefreshCookie(res, result.refreshToken);
    return {
      accessToken: result.accessToken,
      user: result.user,
      // Só presente com EXPOSE_DEV_TOKENS=true fora de produção.
      verificationToken: (result as any).verificationToken,
    };
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('login')
  async login(@Body() dto: LoginDto, @Res({ passthrough: true }) res: Response) {
    const result: any = await this.auth.login(dto.email, dto.password);
    if (result.requires2fa || result.requires2faSetup) return result;
    this.setRefreshCookie(res, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user };
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('login/2fa')
  async loginTwoFactor(@Body() b: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.loginTwoFactor(String(b?.challengeToken ?? ''), String(b?.code ?? ''));
    this.setRefreshCookie(res, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user };
  }

  // Setup restrito de 2FA do admin (ADMIN_2FA_REQUIRED): o setupToken
  // do login só serve para estas duas rotas, sem sessão plena.
  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('2fa-setup/start')
  async setupTwoFactor(@Body() b: any) {
    return this.auth.setupTwoFactorForAdmin(String(b?.setupToken ?? ''), String(b?.password ?? ''));
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('2fa-setup/enable')
  async enableTwoFactor(@Body() b: any, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.enableTwoFactorForAdmin(String(b?.setupToken ?? ''), String(b?.code ?? ''));
    this.setRefreshCookie(res, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user, recoveryCodes: result.recoveryCodes };
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.tz_refresh;
    if (!token) return { accessToken: null };
    const result = await this.auth.refresh(token);
    this.setRefreshCookie(res, result.refreshToken);
    return { accessToken: result.accessToken, user: result.user };
  }

  @HttpCode(HttpStatus.OK)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.tz_refresh;
    if (token) await this.auth.revoke(token);
    this.clearRefreshCookie(res);
    return { success: true };
  }

  @Get('me')
  me(@Req() req: Request & { user: { id: string } }) { return this.auth.me(req.user.id); }
}
