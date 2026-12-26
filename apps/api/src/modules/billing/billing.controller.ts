import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Headers,
  Query,
  Req,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { ListQueryDto } from '../../common/pagination';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { BillingService } from './billing.service';
import { ChangePlanDto, CreatePlanDto, SubscribeDto, UpdatePlanDto } from './dto/billing.dto';

/** Vitrine pública de planos (somente ativos e públicos). */
@Controller('plans')
export class PlansController {
  constructor(private readonly billing: BillingService) {}

  @Public()
  @Get()
  listPublic() {
    return this.billing.listPublicPlans();
  }
}

/** Assinatura da organização (tenant): leitura para membro, escrita ADMIN+. */
@Controller('organizations/:organizationId/billing')
export class OrganizationBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  current(@Req() req: any, @Param('organizationId') organizationId: string) {
    return this.billing.current(req.user.id, organizationId, req.user.roles);
  }

  @Post('subscribe')
  subscribe(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Body() dto: SubscribeDto,
  ) {
    return this.billing.subscribe(req.user.id, organizationId, dto);
  }

  @Post('change-plan')
  changePlan(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Body() dto: ChangePlanDto,
  ) {
    return this.billing.changePlan(req.user.id, organizationId, dto);
  }

  @Post('cancel')
  cancel(@Req() req: any, @Param('organizationId') organizationId: string) {
    return this.billing.cancel(req.user.id, organizationId);
  }

  @Post('reactivate')
  reactivate(@Req() req: any, @Param('organizationId') organizationId: string) {
    return this.billing.reactivate(req.user.id, organizationId);
  }

  @Get('invoices')
  invoices(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Query() query: ListQueryDto,
  ) {
    return this.billing.listInvoices(req.user.id, organizationId, req.user.roles, query);
  }

  /**
   * Confirmação de fatura. Em produção, só o admin da plataforma
   * (reconciliação manual) — a confirmação automática vem do webhook
   * assinado do gateway (Fase 2). Fora de produção com provider mock,
   * o ADMIN da organização pode confirmar para testar o fluxo.
   */
  @Post('invoices/:invoiceId/confirm-payment')
  async confirmPayment(
    @Req() req: any,
    @Param('organizationId') organizationId: string,
    @Param('invoiceId') invoiceId: string,
  ) {
    const isPlatformAdmin = (req.user.roles as UserRole[]).includes(UserRole.ADMIN);
    const mockAllowed =
      process.env.PAYMENT_PROVIDER === 'mock' && process.env.NODE_ENV !== 'production';
    if (!isPlatformAdmin && !mockAllowed) {
      throw new ForbiddenException(
        'Pagamento de assinatura só é confirmado pelo gateway ou pela administração da plataforma.',
      );
    }
    if (!isPlatformAdmin) {
      // Mock de desenvolvimento: exige ADMIN+ do tenant e fatura dele.
      const current = await this.billing.current(req.user.id, organizationId, req.user.roles);
      if (current.myRole !== 'OWNER' && current.myRole !== 'ADMIN') {
        throw new ForbiddenException('Apenas administradores da organização.');
      }
    }
    const invoices = await this.billing.listInvoices(
      req.user.id,
      organizationId,
      req.user.roles,
      Object.assign(new ListQueryDto(), { page: 1, limit: 100 }),
    );
    if (!invoices.data.some((i: any) => i.id === invoiceId)) {
      throw new ForbiddenException('Fatura não pertence a esta organização.');
    }
    return this.billing.confirmInvoicePayment(
      invoiceId,
      isPlatformAdmin ? 'admin_manual' : 'mock_provider',
      req.user.id,
    );
  }
}

/** Webhook do gateway recorrente: público, assinatura verificada no serviço. */
@Controller('billing/webhook')
export class BillingWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Public()
  @Post('pagarme')
  receive(
    @Headers('x-hub-signature') signature: string | undefined,
    @Req() req: any,
    @Body() body: any,
  ) {
    return this.billing.handleGatewayWebhook(
      req.rawBody ?? Buffer.from(JSON.stringify(body)),
      signature,
      body,
    );
  }
}

/** Administração da plataforma: CRUD de planos e operação do ciclo. */
@Controller('admin/billing')
@Roles(UserRole.ADMIN)
export class AdminBillingController {
  constructor(private readonly billing: BillingService) {}

  @Get('plans')
  listPlans(@Query() query: ListQueryDto) {
    return this.billing.adminListPlans(query);
  }

  @Post('plans')
  createPlan(@Req() req: any, @Body() dto: CreatePlanDto) {
    return this.billing.createPlan(req.user.id, dto);
  }

  @Patch('plans/:id')
  updatePlan(@Req() req: any, @Param('id') id: string, @Body() dto: UpdatePlanDto) {
    return this.billing.updatePlan(req.user.id, id, dto);
  }

  @Delete('plans/:id')
  deletePlan(@Req() req: any, @Param('id') id: string) {
    return this.billing.deletePlan(req.user.id, id);
  }

  /** Gateway recorrente configurado? (sem segredo, só estado). */
  @Get('gateway-status')
  gatewayStatus() {
    return this.billing.gatewayStatus();
  }

  /** Roda o ciclo de billing agora (renovação/dunning/trial). */
  @Post('run-cycle')
  runCycle() {
    return this.billing.runBillingCycle();
  }

  @Post('invoices/:invoiceId/confirm-payment')
  confirmPayment(@Req() req: any, @Param('invoiceId') invoiceId: string) {
    return this.billing.confirmInvoicePayment(invoiceId, 'admin_manual', req.user.id);
  }

  @Post('invoices/:invoiceId/fail-payment')
  failPayment(
    @Req() req: any,
    @Param('invoiceId') invoiceId: string,
    @Body() body: { reason?: string },
  ) {
    return this.billing.failInvoicePayment(
      invoiceId,
      body?.reason?.slice(0, 200) || 'Falha reportada pela administração',
      req.user.id,
    );
  }
}
