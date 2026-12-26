import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import {
  decryptGameKeyWith,
  encryptGameKeyWith,
  hashGameKeyWith,
} from '../src/common/game-key-crypto';
import { rotateEncryptionKey } from '../src/common/key-rotation';

// Import de catálogo CSV (admin) + rotação de KEY_ENCRYPTION_KEY.
// Banco de desenvolvimento compartilhado: tudo com suffix único e
// asserções escopadas nos registros criados aqui.
describe('Catálogo CSV (admin) e rotação de chave (e2e)', () => {
  let app: INestApplication;
  let base: string;
  let prisma: PrismaService;
  const suffix = Date.now().toString(36);
  const password = 'senha-teste-123';
  let adminToken: string;
  let adminId: string;
  let buyerToken: string;
  let organizationId: string;

  process.env.KEY_ENCRYPTION_KEY =
    process.env.KEY_ENCRYPTION_KEY || 'chave-de-teste-keys-32-caracteres-minimo';

  async function req(path: string, opts: any = {}) {
    const res = await fetch(`${base}/api/v1${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'content-type': 'application/json',
        ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    const json: any = await res.json().catch(() => null);
    return { status: res.status, json };
  }

  async function registerAndLogin(email: string, name: string) {
    expect(
      (await req('/auth/register', { method: 'POST', body: { email, name, password, acceptedTerms: true } })).status,
    ).toBe(201);
    const login = await req('/auth/login', { method: 'POST', body: { email, password } });
    expect(login.status).toBe(200);
    return login.json.accessToken as string;
  }

  function importCsv(csv: string, token: string = adminToken, org: string = organizationId) {
    return req('/admin/catalog/import', {
      method: 'POST', token, body: { organizationId: org, csv, fileName: 'catalogo.csv' },
    });
  }

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false, rawBody: true });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    prisma = app.get(PrismaService);
    await app.listen(0);
    base = await app.getUrl();

    const adminEmail = `admin-catalogo-${suffix}@tz.test`;
    await registerAndLogin(adminEmail, 'Admin Catálogo');
    const admin = await prisma.user.update({
      where: { email: adminEmail }, data: { roles: ['ADMIN'] },
    });
    adminId = admin.id;
    adminToken = (await req('/auth/login', { method: 'POST', body: { email: adminEmail, password } })).json.accessToken;
    buyerToken = await registerAndLogin(`comprador-catalogo-${suffix}@tz.test`, 'Comprador Catálogo');

    const org = await prisma.organization.create({
      data: { name: `Org Catálogo ${suffix}`, slug: `org-catalogo-${suffix}`, createdById: adminId },
    });
    organizationId = org.id;
  }, 90000);

  afterAll(async () => {
    await app?.close();
  });

  it('permissão: 401 sem login, 403 não-admin', async () => {
    const csv = `name,slug,platform,priceCents\nJogo X,jogo-x-${suffix},STEAM,1000`;
    expect((await req('/admin/catalog/import', { method: 'POST', body: { organizationId, csv } })).status).toBe(401);
    expect((await importCsv(csv, buyerToken)).status).toBe(403);
    expect(await prisma.product.findUnique({ where: { slug: `jogo-x-${suffix}` } })).toBeNull();
  }, 60000);

  it('import válido: draft, GAME_KEY, oferta com preço do arquivo, auditoria', async () => {
    const slugSteam = `jogo-import-steam-${suffix}`;
    const slugMs = `jogo-import-ms-${suffix}`;
    const csv = [
      'name,slug,platform,category,priceCents,coverUrl,description',
      `Jogo Import Steam,${slugSteam},STEAM,Ação,4990,https://example.com/capa.jpg,"Descrição com, vírgula"`,
      `Jogo Import MS,${slugMs},Microsoft PC,Jogos,,https://example.com/ms.jpg,`,
    ].join('\n');
    // Segunda linha usa price em vez de priceCents: arquivo separado
    // para exercitar as duas colunas sem divergência.
    const first = await importCsv(csv.split('\n').slice(0, 2).join('\n'));
    expect(first.status).toBe(200);
    expect(first.json).toMatchObject({ organizationId, totalRows: 1, imported: 1, skipped: 0, errors: 0 });
    expect(first.json.rows[0]).toMatchObject({ line: 2, slug: slugSteam, status: 'imported' });

    const second = await importCsv(
      `name;slug;platform;price\nJogo Import MS;${slugMs};Microsoft PC;49,90`,
    );
    expect(second.status).toBe(200);
    expect(second.json).toMatchObject({ imported: 1, errors: 0 });

    const steam = await prisma.product.findUnique({
      where: { slug: slugSteam }, include: { offers: true },
    });
    expect(steam).toMatchObject({
      status: 'DRAFT', type: 'GAME_KEY', platform: 'STEAM',
      organizationId, producerId: adminId, category: 'Ação',
      coverUrl: 'https://example.com/capa.jpg', description: 'Descrição com, vírgula',
      publishedAt: null,
    });
    expect(steam!.offers).toHaveLength(1);
    expect(steam!.offers[0].price).toBe(4990);

    const ms = await prisma.product.findUnique({
      where: { slug: slugMs }, include: { offers: true },
    });
    expect(ms).toMatchObject({ status: 'DRAFT', platform: 'MICROSOFT_PC' });
    expect(ms!.offers[0].price).toBe(4990);

    // Draft não aparece na vitrine pública.
    expect((await req(`/products/public/${slugSteam}`)).status).toBe(404);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'catalog.imported', userId: adminId, organizationId },
      orderBy: { createdAt: 'desc' },
    });
    expect(audit).not.toBeNull();
    expect((audit!.metadata as any).imported).toBe(1);
  }, 60000);

  it('import via multipart (campo file)', async () => {
    const slug = `jogo-import-file-${suffix}`;
    const form = new FormData();
    form.append('organizationId', organizationId);
    form.append(
      'file',
      new Blob([`name,slug,platform,price\nJogo Arquivo,${slug},STEAM,10.00`], { type: 'text/csv' }),
      'catalogo.csv',
    );
    const res = await fetch(`${base}/api/v1/admin/catalog/import`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminToken}` },
      body: form,
    });
    const json: any = await res.json();
    expect(res.status).toBe(200);
    expect(json).toMatchObject({ imported: 1, errors: 0 });
    const product = await prisma.product.findUnique({
      where: { slug }, include: { offers: true },
    });
    expect(product?.status).toBe('DRAFT');
    expect(product!.offers[0].price).toBe(1000);
  }, 60000);

  it('linhas inválidas viram erro por linha; válida no mesmo arquivo importa', async () => {
    const okSlug = `jogo-import-ok-${suffix}`;
    const csv = [
      'name,slug,platform,priceCents,price,coverUrl',
      `Plataforma Ruim,plat-ruim-${suffix},XBOX,1000,,`,
      `Slug Ruim,Slug_Ruim!,STEAM,1000,,`,
      `Preço Negativo,preco-neg-${suffix},STEAM,-5,,`,
      `Sem Preço,sem-preco-${suffix},STEAM,,,`,
      `Preço Divergente,preco-div-${suffix},STEAM,1000,20.00,`,
      `Capa Ruim,capa-ruim-${suffix},STEAM,1000,,nao-e-url`,
      `Jogo OK,${okSlug},STEAM,1500,,`,
    ].join('\n');
    const res = await importCsv(csv);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ totalRows: 7, imported: 1, skipped: 0, errors: 6 });
    for (const row of res.json.rows.slice(0, 6)) {
      expect(row.status).toBe('error');
      expect(row.errors.length).toBeGreaterThan(0);
    }
    expect(res.json.rows[6]).toMatchObject({ slug: okSlug, status: 'imported' });
    for (const slug of [`plat-ruim-${suffix}`, `preco-neg-${suffix}`, `sem-preco-${suffix}`]) {
      expect(await prisma.product.findUnique({ where: { slug } })).toBeNull();
    }
  }, 60000);

  it('duplicado no banco e no arquivo é skipped, sem sobrescrever', async () => {
    const slug = `jogo-import-dup-${suffix}`;
    const csv = [
      'name,slug,platform,priceCents',
      `Jogo Dup,${slug},STEAM,2000`,
      `Jogo Dup Dois,${slug},STEAM,3000`,
    ].join('\n');
    const first = await importCsv(csv);
    expect(first.json).toMatchObject({ imported: 1, skipped: 1, errors: 0 });
    expect(first.json.rows[1].status).toBe('skipped');

    const again = await importCsv(`name,slug,platform,priceCents\nJogo Dup,${slug},STEAM,9999`);
    expect(again.json).toMatchObject({ imported: 0, skipped: 1, errors: 0 });
    const product = await prisma.product.findUnique({
      where: { slug }, include: { offers: true },
    });
    expect(product!.offers[0].price).toBe(2000);
  }, 60000);

  it('organização explícita e limites do arquivo', async () => {
    const csv = `name,slug,platform,priceCents\nJogo Org,jogo-org-${suffix},STEAM,1000`;
    expect((await req('/admin/catalog/import', { method: 'POST', token: adminToken, body: { csv } })).status).toBe(400);
    expect((await importCsv(csv, adminToken, 'org-inexistente')).status).toBe(400);
    expect((await importCsv('name,slug,platform,colunaX\nJogo,jogo-x,STEAM,1')).status).toBe(400);
    expect((await importCsv('name,slug,platform\nJogo,jogo-x,STEAM')).status).toBe(400);
    const many = ['name,slug,platform,priceCents',
      ...Array.from({ length: 501 }, (_, i) => `Jogo ${i},jogo-limite-${suffix}-${i},STEAM,100`),
    ].join('\n');
    expect((await importCsv(many)).status).toBe(400);
  }, 60000);

  it('rotação: dry-run não escreve; rotaciona, recalcula hash, idempotente', async () => {
    const oldMaterial = `material-antigo-${suffix}-0123456789abcdef`;
    const newMaterial = `material-novo-${suffix}-0123456789abcdef`;
    const product = await prisma.product.findUniqueOrThrow({
      where: { slug: `jogo-import-steam-${suffix}` },
    });
    const plainKeys = [1, 2, 3].map(
      (n) => `${suffix.toUpperCase().padStart(5, 'A').slice(-5)}-ROT${n}X-K${String(n).padStart(4, '0')}`,
    );
    const createdIds: string[] = [];
    for (const plain of plainKeys) {
      const unit = await prisma.keyUnit.create({
        data: {
          productId: product.id, organizationId, platform: 'STEAM',
          keyHash: hashGameKeyWith(oldMaterial, plain),
          keyCiphertext: encryptGameKeyWith(oldMaterial, plain),
          keyLast4: plain.slice(-4),
        },
      });
      createdIds.push(unit.id);
    }
    // Já na chave nova + uma ilegível (material desconhecido).
    const alreadyPlain = `${suffix.toUpperCase().padStart(5, 'B').slice(-5)}-JA000-NOVO1`;
    const already = await prisma.keyUnit.create({
      data: {
        productId: product.id, organizationId, platform: 'STEAM',
        keyHash: hashGameKeyWith(newMaterial, alreadyPlain),
        keyCiphertext: encryptGameKeyWith(newMaterial, alreadyPlain),
        keyLast4: alreadyPlain.slice(-4),
      },
    });
    createdIds.push(already.id);
    const brokenPlain = `${suffix.toUpperCase().padStart(5, 'C').slice(-5)}-QUEB1-RADA1`;
    const broken = await prisma.keyUnit.create({
      data: {
        productId: product.id, organizationId, platform: 'STEAM',
        keyHash: hashGameKeyWith('material-desconhecido-0123456789', brokenPlain),
        keyCiphertext: encryptGameKeyWith('material-desconhecido-0123456789', brokenPlain),
        keyLast4: brokenPlain.slice(-4),
      },
    });
    createdIds.push(broken.id);

    const webhookSecret = `whsec_teste-rotacao-${suffix}`;
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        organizationId, url: 'https://example.com/hook', events: ['order.paid'],
        secretCiphertext: encryptGameKeyWith(oldMaterial, webhookSecret),
        secretHash: 'hash-nao-depende-da-chave', secretPrefix: webhookSecret.slice(0, 14),
        createdById: adminId,
      },
    });

    try {
      // Escopo: o banco compartilhado pode ter outras keys; as
      // asserções de contagem usam um prisma filtrado? Não — a
      // rotação varre a tabela toda. Para não tocar dados alheios,
      // o teste roda com batch e confere as linhas criadas aqui;
      // contagens globais só são checadas por >=.
      const before = await prisma.keyUnit.findMany({ where: { id: { in: createdIds } } });
      const dry = await rotateEncryptionKey(prisma as any, {
        oldMaterial, newMaterial, dryRun: true, batchSize: 2,
      });
      expect(dry.dryRun).toBe(true);
      expect(dry.keyUnits.rotated).toBeGreaterThanOrEqual(3);
      expect(dry.keyUnits.undecryptable).toBeGreaterThanOrEqual(1);
      const afterDry = await prisma.keyUnit.findMany({ where: { id: { in: createdIds } } });
      expect(afterDry.map((u) => u.keyCiphertext).sort())
        .toEqual(before.map((u) => u.keyCiphertext).sort());

      const report = await rotateEncryptionKey(prisma as any, {
        oldMaterial, newMaterial, batchSize: 2,
      });
      expect(report.keyUnits.rotated).toBeGreaterThanOrEqual(3);

      const units = await prisma.keyUnit.findMany({ where: { id: { in: createdIds } } });
      const byId = new Map(units.map((u) => [u.id, u]));
      plainKeys.forEach((plain, i) => {
        const unit = byId.get(createdIds[i])!;
        expect(decryptGameKeyWith(newMaterial, unit.keyCiphertext)).toBe(plain);
        expect(decryptGameKeyWith(oldMaterial, unit.keyCiphertext)).toBeNull();
        expect(unit.keyHash).toBe(hashGameKeyWith(newMaterial, plain));
        expect(unit.keyLast4).toBe(plain.slice(-4));
      });
      expect(decryptGameKeyWith(newMaterial, byId.get(already.id)!.keyCiphertext)).toBe(alreadyPlain);
      // Ilegível fica intocada.
      expect(byId.get(broken.id)!.keyCiphertext)
        .toBe(before.find((u) => u.id === broken.id)!.keyCiphertext);

      const rotatedEndpoint = await prisma.webhookEndpoint.findUniqueOrThrow({
        where: { id: endpoint.id },
      });
      expect(decryptGameKeyWith(newMaterial, rotatedEndpoint.secretCiphertext)).toBe(webhookSecret);
      expect(rotatedEndpoint.secretHash).toBe('hash-nao-depende-da-chave');

      // Idempotente: segunda passada não rotaciona as nossas linhas.
      const ciphertexts = units.map((u) => u.keyCiphertext).sort();
      await rotateEncryptionKey(prisma as any, { oldMaterial, newMaterial, batchSize: 2 });
      const afterSecond = await prisma.keyUnit.findMany({ where: { id: { in: createdIds } } });
      expect(afterSecond.map((u) => u.keyCiphertext).sort()).toEqual(ciphertexts);

      const audit = await prisma.auditLog.findFirst({
        where: { action: 'keys.encryption_rotated' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit).not.toBeNull();
      expect(JSON.stringify(audit!.metadata)).not.toContain(plainKeys[0]);

      await expect(
        rotateEncryptionKey(prisma as any, { oldMaterial: newMaterial, newMaterial }),
      ).rejects.toThrow(/iguais/);
    } finally {
      await prisma.keyUnit.deleteMany({ where: { id: { in: createdIds } } });
      await prisma.webhookEndpoint.deleteMany({ where: { id: endpoint.id } });
    }
  }, 120000);
});
