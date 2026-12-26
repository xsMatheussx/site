// Testes de componente sem dependência nova: transpila o .tsx com o
// TypeScript que já é devDependency e renderiza com react-dom/server,
// rodando no runner nativo do Node (node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import React from 'react';
import { renderToString } from 'react-dom/server';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));

const moduleCache = new Map();

function loadModule(filename) {
  if (moduleCache.has(filename)) return moduleCache.get(filename);
  const source = readFileSync(filename, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: filename,
  });
  const mod = { exports: {} };
  moduleCache.set(filename, mod.exports);
  const localRequire = (id) => {
    if (id === 'react') return React;
    if (id === 'react/jsx-runtime') return require('react/jsx-runtime');
    if (id.endsWith('.css')) return {};
    if (id === 'next/link') {
      return {
        __esModule: true,
        default: ({ href, children, ...props }) =>
          React.createElement('a', { href, ...props }, children),
      };
    }
    if (id === 'next/navigation') {
      return {
        usePathname: () => '/',
        useRouter: () => ({ push() {}, replace() {} }),
        useSearchParams: () => new URLSearchParams(),
      };
    }
    if (id === 'next/image') {
      return {
        __esModule: true,
        default: (props) => React.createElement('img', props),
      };
    }
    if (id.startsWith('./') || id.startsWith('../')) {
      const base = join(dirname(filename), id);
      for (const candidate of [base, `${base}.tsx`, `${base}.ts`]) {
        try {
          return loadModule(candidate);
        } catch {
          // tenta a próxima extensão
        }
      }
      throw new Error(`Módulo local não encontrado: ${id} (de ${filename})`);
    }
    return require(id);
  };
  new Function('module', 'exports', 'require', outputText)(
    mod,
    mod.exports,
    localRequire,
  );
  moduleCache.set(filename, mod.exports);
  return mod.exports;
}

function loadComponent(relativePath) {
  return loadModule(join(here, '..', relativePath)).default;
}

const ProducerVisual = loadComponent('app/components/ProducerVisual.tsx');
const ContextStage = loadComponent('app/components/ContextStage.tsx');

test('ProducerVisual mostra métricas e estado ativo', () => {
  const html = renderToString(
    React.createElement(ProducerVisual, {
      products: 5,
      published: 3,
      drafts: 2,
      offers: 4,
    }),
  );
  assert.match(html, /STORE PULSE/);
  assert.match(html, /ATIVO/);
  assert.match(html, /Catálogo/);
  assert.match(html, />5</);
  assert.match(html, /2 rascunhos esperando você/);
});

test('ProducerVisual sem publicados mostra PREPARANDO e singular de rascunho', () => {
  const html = renderToString(
    React.createElement(ProducerVisual, {
      products: 1,
      published: 0,
      drafts: 1,
      offers: 0,
    }),
  );
  assert.match(html, /PREPARANDO/);
  assert.match(html, /1 rascunho esperando você/);
});

test('ProducerVisual sem rascunhos mostra tudo pronto', () => {
  const html = renderToString(
    React.createElement(ProducerVisual, {
      products: 2,
      published: 2,
      drafts: 0,
      offers: 2,
    }),
  );
  assert.match(html, /Tudo pronto para vender/);
});

test('ContextStage usa o rótulo da seção e estado vazio', () => {
  const html = renderToString(
    React.createElement(ContextStage, {
      area: 'producer',
      section: 'orders',
      count: 0,
    }),
  );
  assert.match(html, /Pedidos em movimento/);
  assert.match(html, /Sem dados ainda/);
  assert.match(html, /aria-hidden="true"/);
});

test('ContextStage com dados e seção desconhecida usa rótulo padrão', () => {
  const html = renderToString(
    React.createElement(ContextStage, {
      area: 'admin',
      section: 'qualquer',
      count: 7,
    }),
  );
  assert.match(html, /Operação em movimento/);
  assert.match(html, /Dados conectados à API/);
});

const CouponSummary = loadComponent('app/components/CouponSummary.tsx');
const OnboardingChecklist = loadComponent('app/components/OnboardingChecklist.tsx');

test('CouponSummary sem cupom mostra preço, PIX e total cheio', () => {
  const html = renderToString(
    React.createElement(CouponSummary, { priceCents: 10000 }),
  );
  assert.match(html, /Produto/);
  assert.match(html, /R\$ 100,00/);
  assert.doesNotMatch(html, /Cupom/);
  assert.match(html, /Pagamento/);
  assert.match(html, /Total/);
});

test('CouponSummary com cupom mostra desconto e total reduzido', () => {
  const html = renderToString(
    React.createElement(CouponSummary, {
      priceCents: 10000,
      discountCents: 2000,
      totalCents: 8000,
      couponCode: 'PROMO20',
    }),
  );
  assert.match(html, /Cupom <!-- -->PROMO20/);
  assert.match(html, /-<!-- -->R\$ 20,00/);
  assert.match(html, /R\$ 80,00/);
});

test('CouponSummary calcula total quando não informado e não fica negativo', () => {
  const html = renderToString(
    React.createElement(CouponSummary, {
      priceCents: 5000,
      discountCents: 9000,
      couponCode: 'TUDO',
    }),
  );
  assert.match(html, /-<!-- -->R\$ 90,00/);
  assert.match(html, /R\$ 0,00/);
});

test('OnboardingChecklist mostra progresso, concluídos e próximas dicas', () => {
  const html = renderToString(
    React.createElement(OnboardingChecklist, {
      steps: [
        { label: 'Conta de produtor', hint: 'Entre na área.', done: true },
        { label: 'Criar produto', hint: 'Cadastre seu primeiro produto digital.', done: false },
        { label: 'Publicar', hint: 'Coloque no marketplace.', done: false },
      ],
    }),
  );
  assert.match(html, /Checklist para começar a vender/);
  assert.match(html, /1<!-- --> de <!-- -->3<!-- --> concluídos/);
  assert.match(html, /Conta de produtor/);
  assert.match(html, /Concluído\./);
  assert.match(html, /Cadastre seu primeiro produto digital\./);
  assert.match(html, /width:33\.33333333333333%/);
});

test('OnboardingChecklist completo mostra operação pronta', () => {
  const html = renderToString(
    React.createElement(OnboardingChecklist, {
      steps: [
        { label: 'Criar produto', hint: 'x', done: true },
        { label: 'Publicar', hint: 'y', done: true },
      ],
    }),
  );
  assert.match(html, /Operação pronta para vender/);
  assert.match(html, /2<!-- --> de <!-- -->2<!-- --> concluídos/);
  assert.match(html, /width:100%/);
});

test('OnboardingChecklist vazio não quebra', () => {
  const html = renderToString(
    React.createElement(OnboardingChecklist, { steps: [] }),
  );
  assert.match(html, /0<!-- --> de <!-- -->0<!-- --> concluídos/);
  assert.match(html, /width:0%/);
});

const PaginationControls = loadComponent('app/components/PaginationControls.tsx');
const AccountSettings = loadComponent('app/components/AccountSettings.tsx');
const SectionView = loadComponent('app/components/SectionView.tsx');

test('PaginationControls some quando há uma página só', () => {
  const html = renderToString(
    React.createElement(PaginationControls, {
      page: 1, pages: 1, total: 3, label: 'produtos', onPage() {},
    }),
  );
  assert.equal(html, '');
});

test('PaginationControls mostra página, total e desabilita Anterior na primeira', () => {
  const html = renderToString(
    React.createElement(PaginationControls, {
      page: 1, pages: 13, total: 250, label: 'produtos', onPage() {},
    }),
  );
  assert.match(html, /Página <!-- -->1<!-- --> de <!-- -->13<!-- --> · <!-- -->250<!-- --> <!-- -->registros/);
  assert.match(html, /aria-label="Paginação de produtos"/);
  assert.match(html, /disabled=""/);
  assert.match(html, /Próxima/);
});

test('PaginationControls na última página desabilita Próxima e usa singular', () => {
  const html = renderToString(
    React.createElement(PaginationControls, {
      page: 2, pages: 2, total: 1, label: 'cliques', onPage() {},
    }),
  );
  assert.match(html, /Página <!-- -->2<!-- --> de <!-- -->2<!-- --> · <!-- -->1<!-- --> <!-- -->registro/);
  assert.match(html, /Anterior/);
});

test('AccountSettings sem login pede login (perfil e segurança)', () => {
  for (const section of ['profile', 'security', 'settings']) {
    const html = renderToString(React.createElement(AccountSettings, { section }));
    assert.match(html, /Faça login para acessar esta área/);
  }
});

test('SectionView do comprador em segurança usa a tela de conta', () => {
  const html = renderToString(
    React.createElement(SectionView, { area: 'buyer', section: 'security' }),
  );
  assert.match(html, /Segurança/);
  assert.match(html, /Faça login para acessar esta área/);
  assert.doesNotMatch(html, /ainda não tem uma API/);
});

test('SectionView de cliques do afiliado pede login em vez de placeholder', () => {
  const html = renderToString(
    React.createElement(SectionView, { area: 'affiliate', section: 'clicks' }),
  );
  assert.match(html, /Cliques/);
  assert.match(html, /Faça login para acessar esta área/);
});

test('SectionView de payouts do afiliado usa a tela real de saldo/saque', () => {
  const html = renderToString(
    React.createElement(SectionView, { area: 'affiliate', section: 'payouts' }),
  );
  assert.match(html, /Pagamentos/);
  assert.match(html, /Faça login para acessar esta área/);
  assert.doesNotMatch(html, /ainda não tem uma API/);
});

test('SectionView de saques e configurações do admin usam telas reais', () => {
  for (const section of ['payouts', 'settings']) {
    const html = renderToString(
      React.createElement(SectionView, { area: 'admin', section }),
    );
    assert.match(html, /Faça login para acessar esta área/);
    assert.doesNotMatch(html, /ainda não tem uma API/);
  }
});

test('SectionView de pagamentos do comprador pede login em vez de placeholder', () => {
  const html = renderToString(
    React.createElement(SectionView, { area: 'buyer', section: 'payments' }),
  );
  assert.match(html, /Pagamentos/);
  assert.match(html, /Faça login para acessar esta área/);
  assert.doesNotMatch(html, /ainda não tem uma API/);
});

const TotpQrCode = loadComponent('app/components/TotpQrCode.tsx');
const { qrMatrix } = loadModule(join(here, '..', 'lib/qr.ts'));
const PayoutSections = loadModule(join(here, '..', 'app/components/PayoutSections.tsx'));

test('TotpQrCode renderiza SVG local com margem e módulos', () => {
  const url =
    'otpauth://totp/TZ%20Store:user%40tz.test?secret=JBSWY3DPEHPK3PXP&issuer=TZ%20Store&algorithm=SHA1&digits=6&period=30';
  const html = renderToString(React.createElement(TotpQrCode, { value: url }));
  assert.match(html, /<svg/);
  assert.match(html, /QR code para configurar o aplicativo autenticador/);
  assert.match(html, /viewBox="0 0 53 53"/); // versão 7 (45) + margem 4+4
  assert.match(html, /<path d="M/);
});

test('qrMatrix gera matriz quadrada com padrões de localização', () => {
  const matrix = qrMatrix('HELLO WORLD');
  assert.equal(matrix.length, 21);
  assert.ok(matrix.every((row) => row.length === 21));
  // Cantos dos três padrões de localização são escuros.
  assert.equal(matrix[0][0], true);
  assert.equal(matrix[0][20], true);
  assert.equal(matrix[20][0], true);
  assert.equal(matrix[3][3], true);
  // Módulo escuro fixo.
  assert.equal(matrix[21 - 8][8], true);
});

test('SectionView de usuários do admin usa tela real de suspensão', () => {
  const html = renderToString(
    React.createElement(SectionView, { area: 'admin', section: 'users' }),
  );
  assert.match(html, /Usuários/);
  assert.match(html, /Faça login para acessar esta área/);
  assert.doesNotMatch(html, /ainda não tem uma API/);
});

test('ProducerPayouts e AdminUsers sem login pedem login', () => {
  for (const Component of [PayoutSections.ProducerPayouts, PayoutSections.AdminUsers]) {
    const html = renderToString(React.createElement(Component));
    assert.match(html, /Faça login para acessar esta área/);
  }
});

const NotificationBell = loadComponent('app/components/NotificationBell.tsx');

test('NotificationBell renderiza sino acessível sem badge quando não há não-lidas', () => {
  const html = renderToString(
    React.createElement(NotificationBell, {
      icon: React.createElement('svg', { 'aria-hidden': 'true' }),
    }),
  );
  assert.match(html, /aria-label="Notificações"/);
  assert.match(html, /aria-expanded="false"/);
  assert.doesNotMatch(html, /99\+/);
});

const FavoriteButtonModule = loadModule(join(here, '..', 'app/components/FavoriteButton.tsx'));
const FavoriteButton = FavoriteButtonModule.default;
const RatingStars = FavoriteButtonModule.RatingStars;

test('RatingStars sem avaliações mostra estado vazio em pt-BR', () => {
  const html = renderToString(React.createElement(RatingStars, { average: null, count: 0 }));
  assert.match(html, /Sem avaliações ainda/);
});

test('RatingStars mostra média com vírgula, estrelas e contagem', () => {
  const html = renderToString(React.createElement(RatingStars, { average: 4.5, count: 2 }));
  assert.match(html, /4,5/);
  assert.match(html, /avaliações/);
  assert.match(html, /aria-label="Nota média 4,5 de 5, em 2 avaliações"/);
});

test('RatingStars singular para uma avaliação', () => {
  const html = renderToString(React.createElement(RatingStars, { average: 5, count: 1 }));
  assert.match(html, /avaliação/);
  assert.doesNotMatch(html, /avaliações/);
});

test('FavoriteButton sem login convida a entrar para favoritar', () => {
  const html = renderToString(
    React.createElement(FavoriteButton, { productId: 'prod-1', favorite: false }),
  );
  assert.match(html, /Favoritar/);
  assert.match(html, /href="\/login"/);
});

test('RatingStars expõe a nota como imagem acessível, sem ler os glifos', () => {
  const html = renderToString(React.createElement(RatingStars, { average: 3, count: 4 }));
  assert.match(html, /role="img"/);
  assert.match(html, /aria-hidden="true"/);
});

test('FavoriteButton sem login nomeia o produto no rótulo acessível', () => {
  const html = renderToString(
    React.createElement(FavoriteButton, { productId: 'prod-1', productName: 'Curso X', favorite: false }),
  );
  assert.match(html, /aria-label="Entrar para favoritar este produto: Curso X"/);
});

const ProductReviews = loadComponent('app/components/ProductReviews.tsx');

test('ProductReviews mostra carregamento anunciado em pt-BR', () => {
  const html = renderToString(React.createElement(ProductReviews, { productId: 'prod-1' }));
  assert.match(html, /role="status"/);
  assert.match(html, /Carregando avaliações/);
  assert.match(html, /Sem avaliações ainda/);
});

const AdminReviews = loadComponent('app/components/AdminReviews.tsx');

test('AdminReviews sem login pede login de administrador', () => {
  const html = renderToString(React.createElement(AdminReviews));
  assert.match(html, /Faça login como administrador para moderar avaliações/);
});

const { apiErrorMessage } = loadModule(join(here, '..', 'lib/api-error.ts'));

test('apiErrorMessage traduz 401 e validação para pt-BR', () => {
  assert.match(apiErrorMessage(401, { message: 'Unauthorized' }, 'x'), /Faça login/);
  assert.equal(
    apiErrorMessage(400, { message: ['rating must not be greater than 5'] }, 'x'),
    'Nota deve ser no máximo 5.',
  );
  assert.match(
    apiErrorMessage(400, { message: ['email must be an email'] }, 'x'),
    /E-mail inválido/,
  );
  assert.match(apiErrorMessage(403, { message: 'Forbidden' }, 'x'), /permissão/);
  // Mensagem já em pt-BR da API é preservada.
  assert.equal(
    apiErrorMessage(409, { message: 'Você já avaliou este produto nesta compra.' }, 'x'),
    'Você já avaliou este produto nesta compra.',
  );
  assert.match(apiErrorMessage(429, null, 'x'), /Muitas tentativas/);
});

const FollowProducerButton = loadComponent('app/components/FollowProducerButton.tsx');

test('FollowProducerButton sem login convida a entrar e mostra seguidores', () => {
  const html = renderToString(
    React.createElement(FollowProducerButton, {
      producerId: 'produtor-1',
      producerName: 'Produtora X',
      initialFollowersCount: 3,
    }),
  );
  assert.match(html, /Seguir produtor/);
  assert.match(html, /href="\/login"/);
  assert.match(html, /3 seguidores/);
});

test('FollowProducerButton na própria vitrine não oferece seguir a si mesmo', () => {
  const html = renderToString(
    React.createElement(FollowProducerButton, {
      producerId: 'produtor-1',
      producerName: 'Produtora X',
      initialFollowersCount: 1,
      isSelf: true,
    }),
  );
  assert.match(html, /Esta é a sua vitrine/);
  assert.match(html, /1 seguidor/);
  assert.doesNotMatch(html, /Seguir produtor/);
});

test('skip-link leva o foco ao conteúdo (alvo focável)', () => {
  const layout = readFileSync(join(here, '..', 'app/layout.tsx'), 'utf8');
  assert.match(layout, /href="#conteudo"/);
  assert.match(layout, /id="conteudo" tabIndex=\{-1\}/);
});

const FollowingPage = loadComponent('app/account/following/page.tsx');

test('FollowingPage sem login convida a entrar e tem item no menu da conta', () => {
  const html = renderToString(React.createElement(FollowingPage));
  assert.match(html, /Produtores que sigo/);
  assert.match(html, /Entre para ver quem você segue/);
  assert.match(html, /href="\/account\/following"/);
});

const { AdminMetricsView } = loadModule(
  join(here, '..', 'app/components/AdminMetrics.tsx'),
);

const metricsFixture = {
  timezone: 'America/Sao_Paulo',
  days: 7,
  period: { from: '2026-12-06', to: '2026-12-12' },
  dailySales: [
    { date: '2026-12-06', sales: 0, revenue: 0 },
    { date: '2026-12-07', sales: 1, revenue: 5000 },
    { date: '2026-12-08', sales: 0, revenue: 0 },
    { date: '2026-12-09', sales: 2, revenue: 15000 },
    { date: '2026-12-10', sales: 0, revenue: 0 },
    { date: '2026-12-11', sales: 1, revenue: 10000 },
    { date: '2026-12-12', sales: 2, revenue: 8000 },
  ],
  totals: {
    sales: 6,
    revenue: 38000,
    paidOrders: 6,
    averageTicket: 6333,
    newProducts: 2,
    newUsers: 5,
  },
  affiliate: { clicks: 4, affiliateSales: 1, conversionRate: 0.25 },
};

test('AdminMetricsView mostra cards, gráfico e tabela acessível do período', () => {
  const html = renderToString(
    React.createElement(AdminMetricsView, {
      metrics: metricsFixture,
      days: 7,
      loading: false,
      error: '',
      onDaysChange: () => {},
    }),
  );
  assert.match(html, /Últimos (<!-- -->)?7(<!-- -->)? dias/);
  assert.match(html, /De 06\/12\/2026 a 12\/12\/2026 \(horário de São Paulo\)/);
  assert.match(html, /Receita no período/);
  assert.match(html, /380,00/);
  assert.match(html, /Ticket médio/);
  assert.match(html, /Conversão de afiliados/);
  assert.match(html, /25%/);
  assert.match(html, /1 venda de afiliado em 4 cliques/);
  assert.match(html, /Produtos novos/);
  assert.match(html, /Usuários novos/);
  assert.match(html, /Receita por dia/);
  assert.match(html, /Ver tabela de vendas por dia/);
  assert.match(html, /<th scope="col">Data<\/th>/);
  assert.match(html, /<td>06\/12\/2026<\/td><td>0<\/td>/);
  assert.match(html, /aria-pressed="true"[^>]*>7(<!-- -->)? dias/);
  assert.match(html, /aria-pressed="false"[^>]*>30(<!-- -->)? dias/);
  assert.match(html, /aria-pressed="false"[^>]*>90(<!-- -->)? dias/);
});

test('AdminMetricsView sem vendas/cliques mostra vazio e travessões', () => {
  const empty = {
    ...metricsFixture,
    dailySales: metricsFixture.dailySales.map((day) => ({ ...day, sales: 0, revenue: 0 })),
    totals: { sales: 0, revenue: 0, paidOrders: 0, averageTicket: null, newProducts: 0, newUsers: 0 },
    affiliate: { clicks: 0, affiliateSales: 0, conversionRate: null },
  };
  const html = renderToString(
    React.createElement(AdminMetricsView, {
      metrics: empty,
      days: 30,
      loading: false,
      error: '',
      onDaysChange: () => {},
    }),
  );
  assert.match(html, /Sem vendas no período selecionado/);
  assert.match(html, /Sem cliques de afiliado no período/);
  assert.match(html, /Sem vendas no período\./);
});

test('AdminMetricsView mostra carregamento e erro anunciados', () => {
  const loadingHtml = renderToString(
    React.createElement(AdminMetricsView, {
      metrics: null,
      days: 30,
      loading: true,
      error: '',
      onDaysChange: () => {},
    }),
  );
  assert.match(loadingHtml, /role="status"/);
  assert.match(loadingHtml, /Carregando métricas/);

  const errorHtml = renderToString(
    React.createElement(AdminMetricsView, {
      metrics: null,
      days: 30,
      loading: false,
      error: 'Não foi possível carregar as métricas.',
      onDaysChange: () => {},
    }),
  );
  assert.match(errorHtml, /role="alert"/);
  assert.match(errorHtml, /Não foi possível carregar as métricas/);
});

const TermosPage = loadComponent('app/termos/page.tsx');
const PrivacidadePage = loadComponent('app/privacidade/page.tsx');
const CookiesPage = loadComponent('app/cookies/page.tsx');
const RegisterPage = loadComponent('app/register/page.tsx');

test('páginas legais renderizam com versão e links entre si', () => {
  const termos = renderToString(React.createElement(TermosPage));
  assert.match(termos, /Termos de Uso/);
  assert.match(termos, /Versão (<!-- -->)?2026-12-12\.v1/);
  assert.match(termos, /href="\/privacidade"/);
  assert.match(termos, /href="\/cookies"/);

  const privacidade = renderToString(React.createElement(PrivacidadePage));
  assert.match(privacidade, /Política de Privacidade/);
  assert.match(privacidade, /LGPD/);
  assert.match(privacidade, /exportar os seus dados/);

  const cookies = renderToString(React.createElement(CookiesPage));
  assert.match(cookies, /Política de Cookies/);
  assert.match(cookies, /tz_refresh/);
  assert.match(cookies, /não usamos cookies de publicidade/i);
});

test('cadastro exige aceite dos termos e oferece marketing opcional', () => {
  const html = renderToString(React.createElement(RegisterPage));
  assert.match(html, /Li e aceito os/);
  assert.match(html, /href="\/termos"/);
  assert.match(html, /href="\/privacidade"/);
  assert.match(html, /novidades e ofertas por e-mail \(opcional\)/);
  assert.match(html, /disabled=""/);
});

const PremiumDashboard = loadComponent('app/components/PremiumDashboard.tsx');

test('dashboard premium renderiza título, períodos e skeleton sem dado falso', () => {
  for (const [kind, title] of [
    ['producer', /Receita em movimento/],
    ['affiliate', /Seu alcance, seu retorno/],
    ['admin', /O pulso da TZ Store/],
  ]) {
    const html = renderToString(React.createElement(PremiumDashboard, { kind }));
    assert.match(html, title);
    assert.match(html, />7(<!-- -->)?d</);
    assert.match(html, />30(<!-- -->)?d</);
    assert.match(html, />90(<!-- -->)?d</);
    assert.match(html, /aria-busy="true"/);
    assert.doesNotMatch(html, /R\$ 0,00/);
  }
});

const LoginPage = loadComponent('app/login/page.tsx');
const ForgotPasswordPage = loadComponent('app/account/forgot-password/page.tsx');
const PlansPage = loadComponent('app/plans/page.tsx');

test('login tem labels, link de recuperação e região aria-live', () => {
  const html = renderToString(React.createElement(LoginPage));
  assert.match(html, /<label[^>]*for="email"/);
  assert.match(html, /<label[^>]*for="password"/);
  assert.match(html, /href="\/account\/forgot-password"/);
  assert.match(html, /Esqueci minha senha/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /href="\/register"/);
});

test('esqueci minha senha tem label de e-mail e volta para o login', () => {
  const html = renderToString(React.createElement(ForgotPasswordPage));
  assert.match(html, /<label[^>]*for="email"/);
  assert.match(html, /Enviar link de recuperação/);
  assert.match(html, /href="\/login"/);
  assert.match(html, /aria-live="polite"/);
});

test('planos mostra skeleton acessível sem inventar preço nem destaque', () => {
  const html = renderToString(React.createElement(PlansPage));
  assert.match(html, /aria-busy="true"/);
  assert.match(html, /Carregando planos/);
  assert.doesNotMatch(html, /R\$/);
  assert.doesNotMatch(html, /Recomendado/);
  assert.doesNotMatch(html, /Anual/);
});

const { ProductCard, Section } = loadModule(join(here, '..', 'app/components/storefront.tsx'));
const ZedAssistant = loadComponent('app/components/ZedAssistant.tsx');

test('card de produto mostra preço, plataforma e avaliação só quando real', () => {
  const html = renderToString(React.createElement(ProductCard, {
    product: {
      id: 'p1', name: 'Jogo Teste', slug: 'jogo-teste', category: 'RPG',
      type: 'GAME_KEY', platform: 'STEAM',
      producer: { id: 'u1', name: 'Produtora' },
      offers: [{ id: 'o1', name: 'Padrão', price: 4990 }],
      rating: { average: 4.5, count: 12 },
      keyAvailability: { platformLabel: 'Key Steam · PC', inStock: true },
    },
  }));
  assert.match(html, /Jogo Teste/);
  assert.match(html, /Key Steam · PC/);
  assert.match(html, /49,90/);
  assert.match(html, /4\.5/);
  assert.match(html, /href="\/product\/jogo-teste"/);

  const semAvaliacao = renderToString(React.createElement(ProductCard, {
    product: {
      id: 'p2', name: 'Sem Nota', slug: 'sem-nota', category: 'Ação',
      offers: [{ id: 'o2', name: 'Padrão', price: 1000 }],
      rating: { average: null, count: 0 },
    },
  }));
  assert.doesNotMatch(semAvaliacao, /★/);
});

test('seção da vitrine mostra estado vazio honesto', () => {
  const html = renderToString(React.createElement(Section, {
    eyebrow: 'Coleção', title: 'Em destaque', empty: 'Nenhum produto publicado ainda.',
  }, React.createElement('p', null, 'conteúdo')));
  assert.match(html, /Nenhum produto publicado ainda/);
  assert.doesNotMatch(html, /conteúdo/);
});

test('assistente é o Zed, sem nome antigo', () => {
  const html = renderToString(React.createElement(ZedAssistant));
  assert.match(html, /Zed/);
  assert.doesNotMatch(html, /ninedtx/i);
});

test('carrinho persiste, soma key e fixa acesso digital em 1', () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, value),
    removeItem: (key) => store.delete(key),
  };
  globalThis.window = { dispatchEvent() {}, addEventListener() {}, removeEventListener() {} };
  const cart = loadModule(join(here, '..', 'lib/cart.ts'));

  cart.clearCart();
  cart.addToCart({ slug: 'jogo-a', quantity: 2, type: 'GAME_KEY', name: 'Jogo A' });
  cart.addToCart({ slug: 'jogo-a', quantity: 3, type: 'GAME_KEY', name: 'Jogo A' });
  cart.addToCart({ slug: 'curso-b', quantity: 5, type: 'COURSE', name: 'Curso B' });
  let items = cart.readCart();
  assert.equal(items.length, 2);
  assert.equal(items.find((item) => item.slug === 'jogo-a').quantity, 5);
  assert.equal(items.find((item) => item.slug === 'curso-b').quantity, 1);
  assert.equal(cart.cartCount(items), 6);

  cart.setCartQuantity('jogo-a', 99);
  assert.equal(cart.readCart().find((item) => item.slug === 'jogo-a').quantity, cart.MAX_KEY_QUANTITY);
  cart.setCartCoupon('jogo-a', ' promo10 ');
  assert.equal(cart.readCart().find((item) => item.slug === 'jogo-a').couponCode, 'PROMO10');
  cart.removeFromCart('curso-b');
  items = cart.readCart();
  assert.deepEqual(items.map((item) => item.slug), ['jogo-a']);
  cart.clearCart();
  assert.deepEqual(cart.readCart(), []);
});

test('botão de carrinho e config de order bump renderizam em pt-BR', () => {
  const CartButton = loadComponent('app/components/CartButton.tsx');
  const cartHtml = renderToString(React.createElement(CartButton));
  assert.match(cartHtml, /Carrinho/);
  assert.match(cartHtml, /aria-label="Abrir carrinho"/);

  const OrderBumpConfig = loadComponent('app/components/OrderBumpConfig.tsx');
  const bumpHtml = renderToString(React.createElement(OrderBumpConfig, {
    product: { id: 'p1', name: 'Jogo A', slug: 'jogo-a', status: 'PUBLISHED' },
    products: [
      { id: 'p1', name: 'Jogo A', slug: 'jogo-a', status: 'PUBLISHED' },
      { id: 'p2', name: 'Jogo B', slug: 'jogo-b', status: 'PUBLISHED' },
      { id: 'p3', name: 'Rascunho', slug: 'rascunho', status: 'DRAFT' },
    ],
    token: 'cookie',
  }));
  assert.match(bumpHtml, /Jogo B/);
  assert.doesNotMatch(bumpHtml, /Rascunho/);
  assert.match(bumpHtml, /Oferta ativa no checkout/);
});
