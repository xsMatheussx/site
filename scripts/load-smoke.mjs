#!/usr/bin/env node
/**
 * Smoke de carga local (sem ferramenta paga): dispara rajadas com
 * concorrência controlada contra marketplace e checkout de uma API já
 * no ar e reporta latências (p50/p95/p99), vazão e erros.
 *
 * Uso:
 *   API_PORT=3101 node apps/api/dist/main.js   # em outro terminal
 *   node scripts/load-smoke.mjs
 *
 * Variáveis: API_URL (padrão http://127.0.0.1:3101/api/v1),
 * CONCURRENCY (25), MARKETPLACE_REQUESTS (300), QUOTE_REQUESTS (200),
 * ORDER_REQUESTS (60).
 *
 * O script cria produtor/produto próprios (dados únicos por execução)
 * e compradores convidados para os pedidos; pagamento é o mock local.
 */
const API = process.env.API_URL || 'http://127.0.0.1:3101/api/v1';
const CONCURRENCY = Number(process.env.CONCURRENCY || 25);
const suffix = Date.now().toString(36);
const password = 'senha-smoke-123';

async function req(path, opts = {}) {
  const started = performance.now();
  const res = await fetch(`${API}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* mantém null */ }
  return { status: res.status, json, ms: performance.now() - started };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

async function burst(name, total, makeRequest) {
  const latencies = [];
  const statuses = new Map();
  let next = 0;
  const started = performance.now();
  async function worker() {
    for (;;) {
      const index = next++;
      if (index >= total) return;
      const result = await makeRequest(index);
      latencies.push(result.ms);
      statuses.set(result.status, (statuses.get(result.status) ?? 0) + 1);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, total) }, worker));
  const elapsedMs = performance.now() - started;
  latencies.sort((a, b) => a - b);
  const errors = [...statuses.entries()].filter(([s]) => s >= 400).reduce((sum, [, n]) => sum + n, 0);
  const summary = {
    name,
    requests: total,
    concurrency: CONCURRENCY,
    elapsedMs: Math.round(elapsedMs),
    rps: Math.round((total / elapsedMs) * 1000),
    p50Ms: Math.round(percentile(latencies, 50)),
    p95Ms: Math.round(percentile(latencies, 95)),
    p99Ms: Math.round(percentile(latencies, 99)),
    maxMs: Math.round(latencies[latencies.length - 1] ?? 0),
    statuses: Object.fromEntries(statuses),
    errors,
  };
  console.log(JSON.stringify(summary));
  return summary;
}

async function setup() {
  const email = `smoke-prod-${suffix}@tz.test`;
  const register = await req('/auth/register', { method: 'POST', body: { email, name: 'Produtor Smoke', password } });
  if (register.status !== 201) throw new Error(`register falhou: ${register.status}`);
  let token = register.json.accessToken;
  await req('/users/me/producer', { method: 'POST', token, body: {} });
  const login = await req('/auth/login', { method: 'POST', body: { email, password } });
  token = login.json.accessToken;
  const slug = `smoke-${suffix}`;
  const created = await req('/products', {
    method: 'POST', token,
    body: { name: 'Produto Smoke', slug, description: 'Produto do smoke de carga.', category: 'Teste', type: 'FILE' },
  });
  if (created.status !== 201) throw new Error(`produto falhou: ${created.status}`);
  await req(`/products/${created.json.id}/offers`, { method: 'POST', token, body: { name: 'Oferta', price: 10000 } });
  await req(`/products/${created.json.id}`, { method: 'PATCH', token, body: { status: 'PUBLISHED' } });
  return slug;
}

const slug = await setup();
const results = [];
results.push(await burst('marketplace-list', Number(process.env.MARKETPLACE_REQUESTS || 300),
  () => req('/products?page=1&limit=24')));
results.push(await burst('marketplace-price-sort', Number(process.env.MARKETPLACE_REQUESTS || 300),
  () => req('/products?page=1&limit=24&sort=price_asc')));
results.push(await burst('marketplace-search', Number(process.env.MARKETPLACE_REQUESTS || 300),
  () => req('/products?page=1&limit=24&q=Produto')));
results.push(await burst('producers-search', Number(process.env.MARKETPLACE_REQUESTS || 300),
  () => req('/producers/search?q=Produtor')));
results.push(await burst('checkout-quote', Number(process.env.QUOTE_REQUESTS || 200),
  () => req(`/checkout/quote/${slug}`)));
results.push(await burst('checkout-order-create', Number(process.env.ORDER_REQUESTS || 60),
  (i) => req('/checkout/orders', {
    method: 'POST',
    body: { slug, name: 'Comprador Smoke', email: `smoke-comp-${i}-${suffix}@tz.test`, method: 'pix' },
  })));

const failed = results.some((r) => r.errors > 0);
console.log(JSON.stringify({ ok: !failed, api: API, slug }));
process.exit(failed ? 1 : 0);
