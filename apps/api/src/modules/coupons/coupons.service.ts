import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { OrganizationsService } from '../organizations/organizations.service';
import { CreateCouponDto } from './dto/create-coupon.dto';
import { UpdateCouponDto } from './dto/update-coupon.dto';

export function normalizeCouponCode(code: string) {
  return code.trim().toUpperCase();
}

@Injectable()
export class CouponsService {
  constructor(private readonly prisma: PrismaService, private readonly organizations: OrganizationsService) {}

  private async assertProductOwner(productId: string, userId: string, roles: UserRole[]) {
    const product = await this.prisma.product.findUnique({ where: { id: productId } });
    if (!product) throw new NotFoundException('Produto não encontrado.');
    await this.organizations.assertProductAccess(product, userId, roles, true);
    return product;
  }

  private parseExpiresAt(value: string | null | undefined) {
    if (value === undefined) return undefined;
    if (value === null) return null;
    const date = new Date(value);
    if (Number.isNaN(date.getTime()) || date <= new Date()) {
      throw new BadRequestException('A validade do cupom precisa ser uma data futura.');
    }
    return date;
  }

  async create(productId: string, userId: string, roles: UserRole[], dto: CreateCouponDto) {
    await this.assertProductOwner(productId, userId, roles);
    const code = normalizeCouponCode(dto.code);
    const existing = await this.prisma.coupon.findUnique({
      where: { productId_code: { productId, code } },
    });
    if (existing) throw new ConflictException('Já existe um cupom com esse código neste produto.');
    return this.prisma.coupon.create({
      data: {
        productId,
        code,
        percentOff: dto.percentOff,
        maxUses: dto.maxUses,
        expiresAt: this.parseExpiresAt(dto.expiresAt) ?? undefined,
        active: dto.active ?? true,
      },
    });
  }

  async list(productId: string, userId: string, roles: UserRole[]) {
    await this.assertProductOwner(productId, userId, roles);
    return this.prisma.coupon.findMany({ where: { productId }, orderBy: { createdAt: 'desc' } });
  }

  async update(id: string, userId: string, roles: UserRole[], dto: UpdateCouponDto) {
    const coupon = await this.prisma.coupon.findUnique({ where: { id } });
    if (!coupon) throw new NotFoundException('Cupom não encontrado.');
    await this.assertProductOwner(coupon.productId, userId, roles);
    if (dto.maxUses !== undefined && dto.maxUses < coupon.usedCount) {
      throw new BadRequestException('O limite de usos não pode ser menor que os usos já registrados.');
    }
    return this.prisma.coupon.update({
      where: { id },
      data: {
        percentOff: dto.percentOff,
        maxUses: dto.maxUses,
        active: dto.active,
        expiresAt: this.parseExpiresAt(dto.expiresAt),
      },
    });
  }

  /** Valida um cupom para o checkout e devolve o desconto em centavos. */
  async validateForCheckout(productId: string, rawCode: string, subtotal: number) {
    const code = normalizeCouponCode(rawCode);
    const coupon = await this.prisma.coupon.findUnique({
      where: { productId_code: { productId, code } },
    });
    if (!coupon || !coupon.active) throw new BadRequestException('Cupom inválido.');
    if (coupon.expiresAt && coupon.expiresAt < new Date()) throw new BadRequestException('Cupom inválido.');
    if (coupon.maxUses !== null && coupon.usedCount >= coupon.maxUses) {
      throw new BadRequestException('Cupom inválido.');
    }
    const discount = Math.floor((subtotal * coupon.percentOff) / 100);
    return { coupon, discount };
  }
}
