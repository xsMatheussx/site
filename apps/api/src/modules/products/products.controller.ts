import { Body, Controller, Delete, Get, Param, Patch, Post, Put, Query, Req, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { UserRole } from '@prisma/client';
import { Public } from '../../common/decorators/public.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { ListProductsQueryDto } from './dto/list-products-query.dto';
import { ProductsService } from './products.service';
import { StorageService } from '../storage/storage.service';

@Controller('products')
export class ProductsController {
  constructor(private readonly products: ProductsService, private readonly storage: StorageService) {}

  @Public()
  @Get()
  list(@Req() req: any, @Query() query: ListProductsQueryDto) { return this.products.publicList(query, req.user?.id); }

  // Antes de ':id': 'storefront' não pode cair na rota de produtor.
  @Public()
  @Get('storefront')
  storefront() { return this.products.storefront(); }

  @Public()
  @Get('public/:slug')
  publicBySlug(@Param('slug') slug: string) { return this.products.publicBySlug(slug); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get('mine')
  mine(@Req() req: any, @Query('q') q?: string) { return this.products.listMine(req.user.id, req.user.roles, q); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get(':id')
  get(@Param('id') id: string, @Req() req: any) { return this.products.findMine(id, req.user.id, req.user.roles); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Post()
  create(@Req() req: any, @Body() dto: CreateProductDto) { return this.products.create(req.user.id, req.user.roles, dto); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Patch(':id')
  update(@Param('id') id: string, @Req() req: any, @Body() dto: UpdateProductDto) { return this.products.update(id, req.user.id, req.user.roles, dto); }

  // Sem endpoint para registrar arquivo por storageKey informada pelo
  // cliente: isso permitiria apontar o produto para arquivo de outro
  // produtor. Arquivo só entra pelo upload abaixo, que grava no storage
  // e registra a chave gerada pelo servidor.

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Post(':id/upload')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 50 * 1024 * 1024 } }))
  async upload(@Param('id') id: string, @Req() req: any, @UploadedFile() file: Express.Multer.File) {
    if (!file) throw new Error('Arquivo obrigatório.');
    // Valida o dono ANTES de gravar: sem órfãos no storage.
    await this.products.findMineWritable(id, req.user.id, req.user.roles);
    const saved = await this.storage.save(file.buffer, file.originalname, file.mimetype);
    return this.products.addUploadedFile(id, req.user.id, req.user.roles, { storageKey: saved.key, fileName: saved.fileName, mimeType: saved.mimeType, size: saved.size });
  }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Get(':id/order-bump')
  getOrderBump(@Param('id') id: string, @Req() req: any) { return this.products.getOrderBump(id, req.user.id, req.user.roles); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Put(':id/order-bump')
  setOrderBump(@Param('id') id: string, @Req() req: any, @Body() body: any) { return this.products.setOrderBump(id, req.user.id, req.user.roles, body ?? {}); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Delete(':id/order-bump')
  removeOrderBump(@Param('id') id: string, @Req() req: any) { return this.products.removeOrderBump(id, req.user.id, req.user.roles); }

  @Roles(UserRole.PRODUCER, UserRole.ADMIN)
  @Post(':id/archive')
  archive(@Param('id') id: string, @Req() req: any) { return this.products.archive(id, req.user.id, req.user.roles); }
}
