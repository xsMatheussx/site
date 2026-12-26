import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../../database/prisma.service';
import { OrganizationsService } from '../organizations/organizations.service';

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService, private readonly organizations: OrganizationsService) {}

  async create(email: string, password: string, name: string, roles: UserRole[] = [UserRole.BUYER]) {
    const normalizedEmail = email.trim().toLowerCase();
    const exists = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (exists) throw new ConflictException('E-mail já cadastrado.');
    const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
    const user = await this.prisma.user.create({
      data: { email: normalizedEmail, passwordHash, roles, name: name.trim() },
      include: { profile: true },
    });
    // NÃO vincular compras de convidado aqui: o e-mail ainda não foi
    // verificado e vincular permitiria herdar a biblioteca de outra
    // pessoa só cadastrando conta com o e-mail dela. O vínculo
    // acontece em delivery.mine/checkout após a verificação.
    return user;
  }

  async findByEmail(email: string) {
    return this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() }, include: { profile: true } });
  }

  async findById(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, include: { profile: true } });
    if (!user) throw new NotFoundException('Usuário não encontrado.');
    return user;
  }

  async verifyPassword(hash: string, password: string) { return argon2.verify(hash, password); }

  async addRole(userId: string, role: UserRole) {
    const user = await this.findById(userId);
    // Select explícito: nunca devolver segredos (passwordHash,
    // totpSecret) nem campos internos da conta.
    const select = {
      id: true, email: true, name: true, status: true, roles: true,
      emailVerifiedAt: true, createdAt: true,
      profile: { select: { name: true, bio: true, avatarUrl: true } },
    } as const;
    const updated = user.roles.includes(role)
      ? await this.prisma.user.findUnique({ where: { id: userId }, select })
      : await this.prisma.user.update({
          where: { id: userId },
          data: { roles: { push: role } },
          select,
        });
    // Virar produtor cria o tenant pessoal (OWNER) na hora; produtos
    // e o plano futuro penduram nessa organização.
    if (role === UserRole.PRODUCER) {
      await this.organizations.ensurePersonalOrganization(userId);
    }
    return updated;
  }

  async close() { await this.prisma.$disconnect(); }
}
