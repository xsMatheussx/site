process.env.EXPOSE_DEV_TOKENS = 'true';

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaClient } from '@prisma/client';
import { AppModule } from '../src/app.module';

// Multi-tenant: organização é o tenant. Usuário de outra organização
// não lê nem altera produto/oferta/cupom alheio; MEMBER lê, ADMIN
// escreve, OWNER gerencia membros; último OWNER é protegido.
describe('Organizações multi-tenant (e2e)', () => {
  let app: INestApplication;
  let base: string;
  const prisma = new PrismaClient();
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* texto puro */ }
    return { status: res.status, json, text };
  }

  async function register(email: string, name: string) {
    const reg = await req('/auth/register', {
      method: 'POST',
      body: { email, name, password, acceptedTerms: true },
    });
    expect(reg.status).toBe(201);
    return reg.json.accessToken as string;
  }

  async function login(email: string) {
    const res = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(res.status).toBe(200);
    return res.json.accessToken as string;
  }

  async function makeProducer(email: string, name: string) {
    await register(email, name);
    let token = await login(email);
    const become = await req('/users/me/producer', { method: 'POST', token, body: {} });
    expect([200, 201]).toContain(become.status);
    token = await login(email);
    return token;
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
    await app.listen(0);
    base = await app.getUrl();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await prisma.$disconnect();
  });

  it('produtor ganha organização pessoal OWNER e produto nasce no tenant', async () => {
    const tokenA = await makeProducer(`org-a-${suffix}@tz.test`, 'Produtor A');
    const orgs = await req('/organizations', { token: tokenA });
    expect(orgs.status).toBe(200);
    expect(orgs.json.data).toHaveLength(1);
    expect(orgs.json.data[0].myRole).toBe('OWNER');
    const organizationId = orgs.json.data[0].id;

    const created = await req('/products', {
      method: 'POST',
      token: tokenA,
      body: {
        name: 'Produto Tenant A',
        slug: `produto-tenant-a-${suffix}`,
        description: 'Produto do tenant A para teste de isolamento.',
        category: 'Teste',
        type: 'FILE',
      },
    });
    expect(created.status).toBe(201);
    expect(created.json.organizationId).toBe(organizationId);
  }, 60000);

  it('isolamento: outro tenant não lê nem altera produto, oferta ou cupom', async () => {
    const tokenA = await login(`org-a-${suffix}@tz.test`);
    const mineA = await req('/products/mine', { token: tokenA });
    const productId = mineA.json.data[0].id;
    const organizationId = mineA.json.data[0].organizationId;

    const tokenB = await makeProducer(`org-b-${suffix}@tz.test`, 'Produtor B');

    // Organização alheia nem confirma existência.
    expect((await req(`/organizations/${organizationId}`, { token: tokenB })).status).toBe(404);
    expect((await req(`/organizations/${organizationId}/members`, { token: tokenB })).status).toBe(404);
    // Produto alheio: sem leitura, sem escrita, fora da listagem.
    expect((await req(`/products/${productId}`, { token: tokenB })).status).toBe(403);
    expect((await req(`/products/${productId}`, {
      method: 'PATCH', token: tokenB, body: { name: 'Invadido' },
    })).status).toBe(403);
    expect((await req(`/products/${productId}/offers`, {
      method: 'POST', token: tokenB, body: { name: 'Oferta invasora', price: 100 },
    })).status).toBe(403);
    expect((await req(`/products/${productId}/coupons`, {
      method: 'POST', token: tokenB, body: { code: 'INVASAO', percentOff: 10 },
    })).status).toBe(403);
    const mineB = await req('/products/mine', { token: tokenB });
    expect(mineB.json.data.map((p: any) => p.id)).not.toContain(productId);
  }, 60000);

  it('convite: MEMBER lê mas não escreve; ADMIN escreve e convida', async () => {
    const tokenA = await login(`org-a-${suffix}@tz.test`);
    const mineA = await req('/products/mine', { token: tokenA });
    const productId = mineA.json.data[0].id;
    const organizationId = mineA.json.data[0].organizationId;

    const emailC = `org-c-${suffix}@tz.test`;
    await register(emailC, 'Membro C');
    const invite = await req(`/organizations/${organizationId}/invitations`, {
      method: 'POST', token: tokenA, body: { email: emailC, role: 'MEMBER' },
    });
    expect(invite.status).toBe(201);
    expect(invite.json.devToken).toBeTruthy();

    // Convite é do e-mail convidado: outro usuário não aceita.
    const tokenB = await login(`org-b-${suffix}@tz.test`);
    expect((await req('/organizations/invitations/accept', {
      method: 'POST', token: tokenB, body: { token: invite.json.devToken },
    })).status).toBe(403);

    let tokenC = await login(emailC);
    const accepted = await req('/organizations/invitations/accept', {
      method: 'POST', token: tokenC, body: { token: invite.json.devToken },
    });
    expect(accepted.status).toBe(201);
    expect(accepted.json.membership.role).toBe('MEMBER');
    // Aceitar de novo não duplica membership.
    expect((await req('/organizations/invitations/accept', {
      method: 'POST', token: tokenC, body: { token: invite.json.devToken },
    })).status).toBe(404);

    tokenC = await login(emailC);
    // MEMBER lê o produto do tenant e ele aparece na listagem...
    expect((await req(`/products/${productId}`, { token: tokenC })).status).toBe(200);
    const mineC = await req('/products/mine', { token: tokenC });
    expect(mineC.json.data.map((p: any) => p.id)).toContain(productId);
    // ...mas não escreve nem gerencia a organização.
    expect((await req(`/products/${productId}`, {
      method: 'PATCH', token: tokenC, body: { name: 'Editado por MEMBER' },
    })).status).toBe(403);
    expect((await req(`/organizations/${organizationId}`, {
      method: 'PATCH', token: tokenC, body: { name: 'Nome novo' },
    })).status).toBe(403);
    expect((await req(`/organizations/${organizationId}/invitations`, {
      method: 'POST', token: tokenC, body: { email: `org-x-${suffix}@tz.test` },
    })).status).toBe(403);

    // OWNER promove a ADMIN: agora escreve e convida.
    const members = await req(`/organizations/${organizationId}/members`, { token: tokenA });
    const memberC = members.json.data.find((m: any) => m.user.email === emailC);
    expect(memberC).toBeTruthy();
    const promoted = await req(`/organizations/${organizationId}/members/${memberC.userId}`, {
      method: 'PATCH', token: tokenA, body: { role: 'ADMIN' },
    });
    expect(promoted.status).toBe(200);
    expect(promoted.json.role).toBe('ADMIN');

    expect((await req(`/products/${productId}`, {
      method: 'PATCH', token: tokenC, body: { name: 'Produto Tenant A (editado pelo ADMIN)' },
    })).status).toBe(200);

    const emailD = `org-d-${suffix}@tz.test`;
    await register(emailD, 'Membro D');
    const inviteD = await req(`/organizations/${organizationId}/invitations`, {
      method: 'POST', token: tokenC, body: { email: emailD, role: 'MEMBER' },
    });
    expect(inviteD.status).toBe(201);
    const tokenD = await login(emailD);
    expect((await req('/organizations/invitations/accept', {
      method: 'POST', token: tokenD, body: { token: inviteD.json.devToken },
    })).status).toBe(201);
    expect((await req(`/products/${productId}`, { token: tokenD })).status).toBe(200);

    // ADMIN remove MEMBER; removido perde o acesso ao tenant na hora.
    const members2 = await req(`/organizations/${organizationId}/members`, { token: tokenA });
    const memberD = members2.json.data.find((m: any) => m.user.email === emailD);
    expect((await req(`/organizations/${organizationId}/members/${memberD.userId}`, {
      method: 'DELETE', token: tokenC,
    })).status).toBe(200);
    expect((await req(`/products/${productId}`, { token: tokenD })).status).toBe(403);
    expect((await req(`/organizations/${organizationId}`, { token: tokenD })).status).toBe(404);
  }, 60000);

  it('último OWNER não pode ser rebaixado, removido nem sair', async () => {
    const tokenA = await login(`org-a-${suffix}@tz.test`);
    const orgs = await req('/organizations', { token: tokenA });
    const organizationId = orgs.json.data[0].id;
    const members = await req(`/organizations/${organizationId}/members`, { token: tokenA });
    const owner = members.json.data.find((m: any) => m.role === 'OWNER');
    expect(owner).toBeTruthy();

    expect((await req(`/organizations/${organizationId}/members/${owner.userId}`, {
      method: 'PATCH', token: tokenA, body: { role: 'ADMIN' },
    })).status).toBe(400);
    expect((await req(`/organizations/${organizationId}/members/${owner.userId}`, {
      method: 'DELETE', token: tokenA,
    })).status).toBe(400);

    // Auditoria registrou o ciclo de vida do tenant.
    const logs = await prisma.auditLog.findMany({
      where: { entity: 'Organization', entityId: organizationId },
      select: { action: true },
    });
    const actions = logs.map((l) => l.action);
    expect(actions).toContain('organization.created');
    expect(actions).toContain('organization.invitation_created');
    expect(actions).toContain('organization.invitation_accepted');
    expect(actions).toContain('organization.member_role_changed');
    expect(actions).toContain('organization.member_removed');
  }, 60000);

  it('criar organização nova concede OWNER e slug duplicado conflita', async () => {
    const tokenB = await login(`org-b-${suffix}@tz.test`);
    const slug = `studio-b-${suffix}`;
    const created = await req('/organizations', {
      method: 'POST', token: tokenB, body: { name: 'Studio B', slug },
    });
    expect(created.status).toBe(201);
    expect(created.json.myRole).toBe('OWNER');
    expect((await req('/organizations', {
      method: 'POST', token: tokenB, body: { name: 'Studio B 2', slug },
    })).status).toBe(409);
    // Convite nunca concede OWNER direto.
    expect((await req(`/organizations/${created.json.id}/invitations`, {
      method: 'POST', token: tokenB,
      body: { email: `org-e-${suffix}@tz.test`, role: 'OWNER' },
    })).status).toBe(400);
  }, 60000);
});
