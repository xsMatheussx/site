#!/usr/bin/env bash
# TZ Store — smoke test pós-deploy (só leitura, não cria dado nenhum).
#
# Uso:
#   WEB_URL=https://loja.seudominio.com.br \
#   API_URL=https://api.seudominio.com.br \
#     ./scripts/smoke-test.sh
#   # ou direto nos containers da VPS, antes do proxy/DNS:
#   WEB_URL=http://127.0.0.1:3000 API_URL=http://127.0.0.1:3001 \
#     ./scripts/smoke-test.sh
#
# Confere: web responde 200, API /observability/ready e /health em 200
# com db/redis ok, e headers de segurança básicos na web. Sai != 0 se
# qualquer conferência falhar. Não substitui o teste manual de cadastro,
# compra sandbox e entrega de key do DEPLOY.md.
set -uo pipefail

WEB_URL="${WEB_URL:-http://127.0.0.1:3000}"
API_URL="${API_URL:-http://127.0.0.1:3001}"
WEB_URL="${WEB_URL%/}"
API_URL="${API_URL%/}"
FAILURES=0

command -v curl >/dev/null 2>&1 || { echo "ERRO: curl não está no PATH" >&2; exit 1; }

check_status() {
  local label="$1" url="$2" expected="$3" code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$url" 2>/dev/null || true)"
  code="${code:-000}"
  if [[ "$code" == "$expected" ]]; then
    echo "OK   $label -> $code ($url)"
  else
    echo "FALHA $label -> $code, esperado $expected ($url)"
    FAILURES=$((FAILURES + 1))
  fi
}

check_body_contains() {
  local label="$1" url="$2" needle="$3" body
  body="$(curl -sS --max-time 15 "$url" 2>/dev/null || true)"
  if [[ "$body" == *"$needle"* ]]; then
    echo "OK   $label contém $needle"
  else
    echo "FALHA $label não contém $needle (resposta: ${body:0:200})"
    FAILURES=$((FAILURES + 1))
  fi
}

check_header() {
  local label="$1" url="$2" header="$3" headers
  headers="$(curl -sS -I --max-time 15 "$url" 2>/dev/null || true)"
  if printf '%s' "$headers" | grep -qi "^${header}:"; then
    echo "OK   $label tem header $header"
  else
    echo "FALHA $label sem header $header"
    FAILURES=$((FAILURES + 1))
  fi
}

check_status "web (home)" "$WEB_URL/" 200
check_status "api ready" "$API_URL/api/v1/observability/ready" 200
check_body_contains "api ready" "$API_URL/api/v1/observability/ready" '"db":"ok"'
check_body_contains "api health" "$API_URL/api/v1/observability/health" '"redis":"ok"'
check_header "web" "$WEB_URL/" "x-content-type-options"
check_header "web" "$WEB_URL/" "content-security-policy"
# HSTS só faz sentido atrás de HTTPS; em http://127.0.0.1 não é exigido.
if [[ "$WEB_URL" == https://* ]]; then
  check_header "web (https)" "$WEB_URL/" "strict-transport-security"
fi

if [[ "$FAILURES" -gt 0 ]]; then
  echo "SMOKE FALHOU: $FAILURES conferência(s). Veja logs: docker compose -f docker-compose.prod.yml logs --tail=100 api web" >&2
  exit 1
fi
echo "SMOKE OK: web e API respondendo. Siga para os testes manuais do DEPLOY.md (cadastro, compra sandbox, key)."
