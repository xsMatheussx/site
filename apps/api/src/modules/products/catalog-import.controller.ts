import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { UserRole } from '@prisma/client';
import { Roles } from '../../common/decorators/roles.decorator';
import {
  CATALOG_IMPORT_MAX_BYTES,
  CatalogImportService,
} from './catalog-import.service';

/**
 * POST /admin/catalog/import (somente ADMIN)
 *
 * Multipart: arquivo CSV no campo `file` + campo `organizationId`.
 * Alternativa JSON: { organizationId, csv: "<conteúdo>", fileName? }.
 * Produtos nascem DRAFT; resposta é o relatório por linha
 * (imported/skipped/error). Ver catalog-import.service.ts.
 */
@Controller('admin/catalog')
export class CatalogImportController {
  constructor(private readonly catalogImport: CatalogImportService) {}

  @Roles(UserRole.ADMIN)
  @HttpCode(HttpStatus.OK)
  @Post('import')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: CATALOG_IMPORT_MAX_BYTES, files: 1 } }),
  )
  async import(
    @Req() req: any,
    @Body() body: any,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const organizationId = typeof body?.organizationId === 'string' ? body.organizationId.trim() : '';
    if (!organizationId) {
      throw new BadRequestException('organizationId é obrigatório: a organização do catálogo é explícita.');
    }

    let csvText: string;
    let sourceName: string | undefined;
    if (file) {
      const name = String(file.originalname ?? '');
      const mime = String(file.mimetype ?? '');
      if (!/\.csv$/i.test(name) && !/(csv|text\/plain)/i.test(mime)) {
        throw new BadRequestException('Arquivo deve ser .csv.');
      }
      csvText = file.buffer.toString('utf8');
      sourceName = name || undefined;
    } else if (typeof body?.csv === 'string' && body.csv.trim()) {
      csvText = body.csv;
      sourceName = typeof body.fileName === 'string' ? body.fileName : undefined;
    } else {
      throw new BadRequestException('Envie o CSV no campo file (multipart) ou em csv (JSON).');
    }

    return this.catalogImport.importCatalog(req.user.id, organizationId, csvText, sourceName);
  }
}
