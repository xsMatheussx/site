/**
 * Seed de DESENVOLVIMENTO da TZ Store.
 *
 * Popula o banco local com um produtor, um comprador e produtos
 * publicados para o marketplace não nascer vazio e o fluxo
 * produtor -> produto -> checkout -> biblioteca poder ser testado.
 *
 * Idempotente: pode rodar quantas vezes quiser (upsert por
 * e-mail/slug). Recusa rodar em produção.
 *
 * Uso: pnpm --filter @tz/api db:seed [-- --clean]  (--clean remove dados de teste)
 * Contas locais: produtor@tz.local / comprador@tz.local
 * Senha (só dev): senha-dev-123
 */
// O Prisma Client não carrega .env sozinho fora do Nest; carrega aqui.
for (const candidate of [
  require('node:path').join(__dirname, '.env'),
  require('node:path').join(__dirname, '..', '..', '.env'),
]) {
  try {
    process.loadEnvFile(candidate);
    break;
  } catch {}
}

const { PrismaClient } = require('@prisma/client');
const argon2 = require('argon2');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

if (process.env.NODE_ENV === 'production') {
  console.error('Seed de desenvolvimento recusado em produção.');
  process.exit(1);
}

const prisma = new PrismaClient();

const PRODUCTS = [
  {
    slug: 'guia-vender-produtos-digitais',
    name: 'Guia: vender produtos digitais do zero',
    description:
      'Passo a passo direto para criar, precificar e vender seu primeiro produto digital na TZ Store.',
    category: 'Cursos',
    type: 'FILE',
    price: 4990,
    fileName: 'guia-vender-produtos-digitais.txt',
    fileContent:
      'TZ Store — Guia de desenvolvimento\n\nConteúdo de teste gerado pelo seed local.\n',
  },
  {
    slug: 'pack-templates-resenha',
    name: 'Pack de templates para criadores',
    description:
      'Templates prontos para divulgar seu produto nas redes sociais sem perder tempo com design.',
    category: 'Templates',
    type: 'FILE',
    price: 2990,
    fileName: 'pack-templates.txt',
    fileContent: 'TZ Store — Pack de templates (seed de desenvolvimento)\n',
  },
  {
    slug: 'ebook-afiliados-iniciantes',
    name: 'E-book: afiliados para iniciantes',
    description:
      'Como escolher produtos, divulgar seu link de afiliado e acompanhar suas comissões.',
    category: 'E-books',
    type: 'FILE',
    price: 1990,
    fileName: 'ebook-afiliados.txt',
    fileContent: 'TZ Store — E-book de afiliados (seed de desenvolvimento)\n',
  },
  {
    slug: 'planilha-controle-financeiro-criador',
    name: 'Planilha de controle financeiro para criadores',
    description:
      'Controle vendas, comissões e impostos do seu produto digital em uma planilha simples e direta.',
    category: 'Templates',
    type: 'FILE',
    price: 2490,
    fileName: 'planilha-controle-financeiro.txt',
    fileContent: 'TZ Store — Planilha de controle (seed de desenvolvimento)\n',
  },
  {
    slug: 'curso-copy-pagina-de-vendas',
    name: 'Curso rápido: copy para página de vendas',
    description:
      'Estrutura de página que vende: headline, prova, oferta e chamada para ação, com exemplos comentados.',
    category: 'Cursos',
    type: 'FILE',
    price: 7990,
    fileName: 'curso-copy-pagina-de-vendas.txt',
    fileContent: 'TZ Store — Curso de copy (seed de desenvolvimento)\n',
  },
  {
    slug: 'checklist-lancamento-infoproduto',
    name: 'Checklist de lançamento de infoproduto',
    description:
      'Do cadastro do produto ao primeiro checkout: tudo que conferir antes de divulgar seu link.',
    category: 'E-books',
    type: 'FILE',
    price: 1490,
    fileName: 'checklist-lancamento.txt',
    fileContent: 'TZ Store — Checklist de lançamento (seed de desenvolvimento)\n',
  },
];

async function upsertUser(email, name, roles, passwordHash) {
  return prisma.user.upsert({
    where: { email },
    update: { name, roles, status: 'ACTIVE' },
    create: { email, name, roles, passwordHash, status: 'ACTIVE' },
  });
}


// --clean: remove dados de teste (produtos fora do seed, usuários
// @tz.test e pedidos deles) para a vitrine local ficar apresentável.
// Só desenvolvimento; produção já é recusada acima.
async function cleanTestData() {
  const seedSlugs = PRODUCTS.map((item) => item.slug);
  const testProducts = await prisma.product.findMany({
    where: { slug: { notIn: seedSlugs } },
    select: { id: true },
  });
  const productIds = testProducts.map((item) => item.id);
  const testCustomers = await prisma.customer.findMany({
    where: { email: { endsWith: '@tz.test' } },
    select: { id: true },
  });
  const customerIds = testCustomers.map((item) => item.id);
  const orders = await prisma.order.findMany({
    where: {
      OR: [
        { productId: { in: productIds } },
        { customerId: { in: customerIds } },
      ],
    },
    select: { id: true },
  });
  const orderIds = orders.map((item) => item.id);
  const payments = await prisma.payment.findMany({
    where: { orderId: { in: orderIds } },
    select: { id: true },
  });
  const paymentIds = payments.map((item) => item.id);

  await prisma.financialEntry.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.commission.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.sale.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.access.deleteMany({ where: { orderId: { in: orderIds } } });
  await prisma.refund.deleteMany({ where: { paymentId: { in: paymentIds } } });
  await prisma.dispute.deleteMany({ where: { paymentId: { in: paymentIds } } });
  await prisma.payment.deleteMany({ where: { id: { in: paymentIds } } });
  await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
  await prisma.affiliateLink.deleteMany({ where: { productId: { in: productIds } } });
  await prisma.affiliateProgram.deleteMany({ where: { productId: { in: productIds } } });
  await prisma.productFile.deleteMany({ where: { productId: { in: productIds } } });
  await prisma.offer.deleteMany({ where: { productId: { in: productIds } } });
  await prisma.access.deleteMany({ where: { productId: { in: productIds } } });
  const removedProducts = await prisma.product.deleteMany({
    where: { id: { in: productIds } },
  });
  await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
  const removedUsers = await prisma.user.deleteMany({
    where: { email: { endsWith: '@tz.test' } },
  });
  console.log(
    `limpeza: ${removedProducts.count} produtos de teste e ${removedUsers.count} usuários @tz.test removidos`,
  );
}

async function main() {
  if (process.argv.includes('--clean')) await cleanTestData();
  const passwordHash = await argon2.hash('senha-dev-123', {
    type: argon2.argon2id,
  });

  const producer = await upsertUser(
    'produtor@tz.local',
    'Produtor TZ (dev)',
    ['BUYER', 'PRODUCER'],
    passwordHash,
  );
  await upsertUser(
    'comprador@tz.local',
    'Comprador TZ (dev)',
    ['BUYER'],
    passwordHash,
  );

  // Tenant do produtor do seed (mesma organização pessoal do backfill).
  const organization = await prisma.organization.upsert({
    where: { slug: `org-${producer.id}` },
    update: {},
    create: {
      name: 'Produtor TZ (dev)',
      slug: `org-${producer.id}`,
      createdById: producer.id,
    },
  });
  await prisma.membership.upsert({
    where: {
      organizationId_userId: { organizationId: organization.id, userId: producer.id },
    },
    update: { role: 'OWNER' },
    create: { organizationId: organization.id, userId: producer.id, role: 'OWNER' },
  });


  // Planos SaaS (mesmos ids/valores iniciais da migration; o admin
  // edita preço/limites depois pelo CRUD — seed não sobrescreve
  // ajustes feitos no banco, só cria o que falta).
  const PLANS = [
    { id: 'plan_free', name: 'Gratuito', slug: 'gratuito', description: 'Para começar a vender na TZ Store.', priceMonthlyCents: 0, priceYearlyCents: 0, maxProducts: 10, maxAffiliates: 25, maxSalesPerMonth: 500, reportsAccess: true, advancedReports: false, trialDays: 0, isFree: true, sortOrder: 0 },
    { id: 'plan_basic', name: 'Básico', slug: 'basico', description: 'Para quem já vende com regularidade.', priceMonthlyCents: 2990, priceYearlyCents: 29900, maxProducts: 50, maxAffiliates: 200, maxSalesPerMonth: 5000, reportsAccess: true, advancedReports: false, feePixPercent: 3.9, feePixFixedCents: 149, feeCardPercent: 7.9, feeCardFixedCents: 149, trialDays: 14, isFree: false, sortOrder: 1 },
    { id: 'plan_pro', name: 'Profissional', slug: 'profissional', description: 'Para operações em crescimento, com relatórios avançados e taxa menor.', priceMonthlyCents: 7990, priceYearlyCents: 79900, maxProducts: 200, maxAffiliates: 1000, maxSalesPerMonth: 25000, reportsAccess: true, advancedReports: true, feePixPercent: 2.9, feePixFixedCents: 99, feeCardPercent: 6.9, feeCardFixedCents: 99, trialDays: 14, isFree: false, sortOrder: 2 },
    { id: 'plan_premium', name: 'Premium', slug: 'premium', description: 'Limites liberados e a menor taxa da plataforma.', priceMonthlyCents: 19990, priceYearlyCents: 199900, maxProducts: null, maxAffiliates: null, maxSalesPerMonth: null, reportsAccess: true, advancedReports: true, feePixPercent: 1.9, feePixFixedCents: 99, feeCardPercent: 5.9, feeCardFixedCents: 99, trialDays: 14, isFree: false, sortOrder: 3 },
  ];
  for (const plan of PLANS) {
    await prisma.plan.upsert({ where: { slug: plan.slug }, update: {}, create: plan });
  }
  console.log(`planos SaaS: ${PLANS.map((p) => p.slug).join(', ')}`);

  const storageRoot =
    process.env.STORAGE_LOCAL_DIR ?? join(__dirname, 'storage');
  if (!existsSync(storageRoot)) mkdirSync(storageRoot, { recursive: true });

  for (const item of PRODUCTS) {
    const product = await prisma.product.upsert({
      where: { slug: item.slug },
      update: {
        name: item.name,
        description: item.description,
        category: item.category,
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
      create: {
        producerId: producer.id,
        organizationId: organization.id,
        slug: item.slug,
        name: item.name,
        description: item.description,
        category: item.category,
        type: item.type,
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });

    const offer = await prisma.offer.findFirst({
      where: { productId: product.id, status: 'ACTIVE' },
    });
    if (!offer) {
      await prisma.offer.create({
        data: {
          productId: product.id,
          name: 'Oferta padrão',
          price: item.price,
          active: true,
          status: 'ACTIVE',
        },
      });
    }

    const storageKey = `seed-${item.fileName}`;
    writeFileSync(join(storageRoot, storageKey), item.fileContent);
    await prisma.productFile.upsert({
      where: { storageKey },
      update: { productId: product.id, fileName: item.fileName },
      create: {
        productId: product.id,
        fileName: item.fileName,
        storageKey,
        mimeType: 'text/plain',
        size: Buffer.byteLength(item.fileContent),
      },
    });

    console.log(`produto publicado: ${item.slug} (R$ ${(item.price / 100).toFixed(2)})`);
  }

  console.log('Seed de desenvolvimento concluído.');
  console.log('Produtor:  produtor@tz.local / senha-dev-123');
  console.log('Comprador: comprador@tz.local / senha-dev-123');
}

main()
  .catch((error) => {
    console.error(error);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
