import { Controller, Get, Query } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import { AuditService } from '../../common/audit.service';
import { AuditLogsQueryDto } from './dto/integrations.dto';

/**
 * Trilha de auditoria para o admin da plataforma:
 * GET /api/v1/admin/audit-logs?action=&actorId=&organizationId=&from=&to=&page=&limit=
 * (o /admin/logs antigo continua existindo sem filtros).
 */
@Controller('admin')
export class AdminAuditController {
  constructor(private readonly audit: AuditService) {}

  @Roles(UserRole.ADMIN)
  @Get('audit-logs')
  auditLogs(@Query() query: AuditLogsQueryDto) {
    return this.audit.listAuditLogs(query, {
      action: query.action,
      actorId: query.actorId,
      organizationId: query.organizationId,
      targetType: query.targetType,
      from: query.from,
      to: query.to,
    });
  }
}
