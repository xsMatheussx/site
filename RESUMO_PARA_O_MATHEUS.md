# TZ Store — resumo para o Matheus

_Atualizado em 12/12/2026. Este arquivo é um resumo simples do estado do projeto. Nada aqui foi publicado ainda: tudo está salvo localmente, esperando tua aprovação._

## O que o site faz hoje

A TZ Store é um marketplace de produtos digitais para produtores, afiliados e compradores. Hoje, rodando localmente, ela já faz o fluxo completo:

- **Comprador:** navega no marketplace com busca, filtro por categoria, ordenação por preço/nome e paginação; abre a página do produto; compra (inclusive como convidado); recebe acesso e vê a compra na biblioteca; baixa o arquivo. Produto com acesso expirado bloqueia biblioteca/download, e comprar de novo renova. Cupom de desconto funciona no checkout.
- **Produtor:** cria produto com oferta, arquivo e cupom; publica, despublica, arquiva e restaura; acompanha vendas, comissões e pedidos; exporta relatórios em CSV; tem uma tela de "Primeiros passos" com o progresso real da loja.
- **Afiliado:** participa de programas, gera link, acompanha cliques, comissões e saques.
- **Admin:** enxerga métricas e listas com busca, sem expor dados crus do gateway de pagamento.
- **Celular:** a interface ganhou uma camada mobile (telas até 640px) por cima do layout original — o desktop continua intacto, como tu pediu.

## O que foi consertado e melhorado desde o repositório original

O repositório original tinha 1 commit e a própria documentação dizia que instalação, build e testes nunca tinham sido validados. Desde então:

1. **Validação real:** instalação limpa com lockfile congelado (835 dependências), builds e typecheck passando, banco com migrations e seed, fluxo produtor → produto → checkout → entrega provado de ponta a ponta.
2. **Correções de segurança:** respostas da API vazavam hash de senha/token em alguns lugares; compra feita logado não vinculava à conta; checkout tinha URL fixa em `localhost`. Tudo corrigido. Depois veio hardening de produção: configuração insegura falha na subida, CORS fechado, rate limiting de verdade.
3. **Dependências fixadas:** 30 dependências saíram do `latest` para versões exatas, para a instalação ser sempre igual.
4. **Integrações prontas para ligar por configuração** (sem pagar nada ainda): e-mail transacional (SMTP), armazenamento S3/R2, gateway Pagar.me com webhook assinado e proteção contra evento duplicado, incluindo reembolso/chargeback testados.
5. **Marketplace completo:** busca, filtros, ordenação, paginação, URLs compartilháveis, SEO por produto, sitemap automático, acessibilidade (foco visível, contraste, alvos de toque, respeito a movimento reduzido).
6. **Painéis e relatórios:** busca nos painéis de admin/produtor/afiliado (sempre só os dados do próprio usuário), exportação CSV, checklist de onboarding do produtor, mensagens de erro em português.
7. **Performance:** o CSS principal caiu de 11,5 MB para 195 KB, sem mudar nenhuma regra visual.
8. **Infra pronta:** Docker de produção, CI, logs estruturados, métricas, health check e documentação de deploy.

No total: **197 arquivos alterados/criados** em relação ao commit original.

## Testes

- **124 testes e2e de API** e **43 testes de componente web** (números do commit de testes).
- Cobrem, entre outros: fluxo de compra e entrega, cupons, expiração de acesso, webhook de reembolso/chargeback com duplicidade, permissões por dono dos dados e componentes da interface.

## Commits locais prontos para push

São **6 commits locais** sobre o commit original (`943c665 Initial commit - TZ Store v28`), ainda **sem push** para o GitHub:

1. `be4a13d` — chore: infra, CI, Docker de produção e dependências fixadas
2. `68b0f3b` — feat(db): schema, migrations e seed de desenvolvimento
3. `f1cc6b9` — feat(api): marketplace completo, segurança, pagamentos, afiliados, saques, engajamento e e-mails
4. `72b91cc` — feat(web): marketplace, painéis, engajamento, SEO, acessibilidade e camada mobile aditiva
5. `dd10455` — test: 104 e2e de API e 43 testes de componente web
6. `c9c2437` — docs: README, guia de deploy e políticas atualizados

(Este resumo entra como um commit de documentação adicional.)

## O que depende de ti (decisões e pagamentos)

Nada disso foi contratado ou pago. Quando tu disser que é hora, a gente liga:

- **Publicar no GitHub:** aprovar o push dos commits locais para `xsMatheussx/site`.
- **Domínio:** registrar o domínio da loja.
- **VPS com Docker:** servidor para colocar o site no ar (banco PostgreSQL e Redis rodam junto).
- **Pagar.me:** conta no gateway para receber pagamentos de verdade (o código já está pronto; faltam as chaves).
- **R2/S3:** armazenamento dos arquivos dos produtos em produção.
- **SMTP:** serviço de e-mail para verificação de conta e recuperação de senha.
- **Taxa da plataforma (decidida em 2026-12-13):** Pix 4,9% + R$ 1,99 e cartão/boleto 8,9% + R$ 1,99 por venda, descontada do produtor; comissão do afiliado sobre o líquido após a taxa. Compra exige CPF/CNPJ válido e saque exige dados de recebimento completos.
- **Order bump:** decidir se quer oferta extra no checkout e como ela deve funcionar.
- **Prints do iPhone:** regenerar as capturas de tela no tamanho do iPhone ficou pendente (exigia baixar um navegador; não foi repetido sem tu pedir).
- **Placeholders legais:** revisar/preencher os textos de termos de uso, privacidade e cookies com os dados reais da empresa.
- **pnpm audit bloqueado:** a auditoria de vulnerabilidades das dependências não rodou neste ambiente; vale rodar antes de ir para produção.
