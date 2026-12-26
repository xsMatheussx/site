import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, Res } from '@nestjs/common';
import { Request, Response } from 'express';
import { Public } from '../../common/decorators/public.decorator';
import {
  clearSessionCookies,
  REFRESH_COOKIE,
  setSessionCookies,
  wantsCookieSession,
} from '../../common/session-cookies';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  /**
   * Emite os cookies de sessão (tz_access/tz_refresh httpOnly +
   * tz_csrf) e monta o corpo. Com `x-tz-session: cookie` (front web)
   * o accessToken NÃO vai no corpo — JS nunca lê o token. Sem o
   * header, clientes de API/testes seguem recebendo accessToken.
   */
  private sessionResponse(req: Request, res: Response, result: any, extra: Record<string, unknown> = {}) {
    setSessionCookies(res, result.accessToken, result.refreshToken);
    if (wantsCookieSession(req)) return { user: result.user, ...extra };
    return { accessToken: result.accessToken, user: result.user, ...extra };
  }

  @Public()
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.register(dto.email, dto.password, dto.name, {
      marketingConsent: dto.marketingConsent,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
    return this.sessionResponse(req, res, result, {
      // Só presente com EXPOSE_DEV_TOKENS=true fora de produção.
      verificationToken: (result as any).verificationToken,
    });
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('login')
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result: any = await this.auth.login(dto.email, dto.password);
    if (result.requires2fa || result.requires2faSetup) return result;
    return this.sessionResponse(req, res, result);
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('login/2fa')
  async loginTwoFactor(@Body() b: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.loginTwoFactor(String(b?.challengeToken ?? ''), String(b?.code ?? ''));
    return this.sessionResponse(req, res, result);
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
  async enableTwoFactor(@Body() b: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const result = await this.auth.enableTwoFactorForAdmin(String(b?.setupToken ?? ''), String(b?.code ?? ''));
    return this.sessionResponse(req, res, result, { recoveryCodes: result.recoveryCodes });
  }

  @Public()
  @HttpCode(HttpStatus.OK)
  @Post('refresh')
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (!token) return wantsCookieSession(req) ? {} : { accessToken: null };
    const result = await this.auth.refresh(token);
    return this.sessionResponse(req, res, result);
  }

  @HttpCode(HttpStatus.OK)
  @Post('logout')
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = req.cookies?.[REFRESH_COOKIE];
    if (token) await this.auth.revoke(token);
    clearSessionCookies(res);
    return { success: true };
  }

  @Get('me')
  me(@Req() req: Request & { user: { id: string } }) { return this.auth.me(req.user.id); }
}
