#!/usr/bin/env bash
# TZ Store — restaura um backup gerado por scripts/backup-postgres.sh.
#
# ATENÇÃO: o restore SOBRESCREVE o banco alvo (--clean --if-exists):
# objetos existentes com o mesmo nome são apagados e recriados a partir
# do dump. Pare a API antes de restaurar em produção.
#
# Uso (a partir da raiz do repositório):
#   DATABASE_URL='postgresql://usuario:senha@host:5432/tz_store' \
#     ./scripts/restore-postgres.sh --yes backups/tz-store-AAAAMMDDTHHMMSSZ.dump
#   # ou, sem pg_restore no host, via Docker Compose de produção:
#   RESTORE_VIA_DOCKER_COMPOSE=1 ./scripts/restore-postgres.sh --yes backups/<arquivo>.dump
#
# Confirmação explícita é obrigatória: --yes ou RESTORE_CONFIRM=1.
# Se existir <arquivo>.sha256 ao lado, o checksum é validado antes.
#
# Variáveis:
#   DATABASE_URL                 URI postgres:// ou postgresql:// (preferencial)
#   PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE
#                                alternativa à DATABASE_URL (PGDATABASE é exigido)
#   RESTORE_CONFIRM=1            confirma a sobrescrita (equivale a --yes)
#   RESTORE_VIA_DOCKER_COMPOSE=1 roda pg_restore dentro do serviço postgres do
#                                docker-compose.prod.yml (POSTGRES_USER /
#                                POSTGRES_DB, padrões tz / tz_store)
#   DOCKER_COMPOSE_FILE          compose a usar (padrão: docker-compose.prod.yml)
#   DOCKER_COMPOSE_ENV_FILE      --env-file do compose (padrão: .env.production
#                                ao lado do compose, se existir)
#   DOCKER_COMPOSE_POSTGRES_SERVICE  serviço do Postgres (padrão: postgres)
#
# A senha nunca é impressa nem vai na linha de comando do pg_restore.
set -euo pipefail
umask 077

log() { printf '%s\n' "$*"; }
die() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Uso: restore-postgres.sh [--yes] <arquivo.dump>

Restaura um dump custom (-Fc) SOBRESCREVENDO o banco alvo
(pg_restore --clean --if-exists --no-owner --no-privileges
--single-transaction). Pare a API antes de restaurar em produção.

Confirmação explícita obrigatória: --yes ou RESTORE_CONFIRM=1.
Se existir <arquivo>.sha256, o checksum é validado antes do restore.

Conexão: DATABASE_URL (URI postgresql://...) ou variáveis PG*
(PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE).
Sem pg_restore no host: RESTORE_VIA_DOCKER_COMPOSE=1 usa o serviço
postgres do docker-compose.prod.yml. Veja a seção Backup do DEPLOY.md.
EOF
}

CONFIRMED=0
case "${RESTORE_CONFIRM:-}" in
  1|true|yes|sim) CONFIRMED=1 ;;
  ""|0|false|no|nao|não) ;;
  *) die "RESTORE_CONFIRM inválido: '${RESTORE_CONFIRM}' (use 1 para confirmar)" ;;
esac

DUMP_FILE=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --yes) CONFIRMED=1; shift ;;
    --) shift; break ;;
    -*) die "opção desconhecida: $1 (use --help)" ;;
    *)
      [[ -z "$DUMP_FILE" ]] || die "informe um único arquivo de backup"
      DUMP_FILE="$1"; shift ;;
  esac
done
while [[ $# -gt 0 ]]; do
  [[ -z "$DUMP_FILE" ]] || die "informe um único arquivo de backup"
  DUMP_FILE="$1"; shift
done
[[ -n "$DUMP_FILE" ]] || { usage >&2; die "informe o arquivo de backup (.dump)"; }

# --- valida o arquivo antes de qualquer coisa destrutiva --------------------
[[ -f "$DUMP_FILE" ]] || die "arquivo de backup não encontrado: $DUMP_FILE"
[[ -s "$DUMP_FILE" ]] || die "arquivo de backup vazio: $DUMP_FILE"

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    die "nem sha256sum nem shasum encontrados no PATH"
  fi
}

if [[ -f "$DUMP_FILE.sha256" ]]; then
  EXPECTED="$(awk 'NR==1 {print $1}' "$DUMP_FILE.sha256")"
  [[ "$EXPECTED" =~ ^[0-9A-Fa-f]{64}$ ]] \
    || die "checksum ilegível em $DUMP_FILE.sha256; restore abortado"
  ACTUAL="$(sha256_of "$DUMP_FILE")"
  if [[ "$(printf '%s' "$EXPECTED" | tr '[:upper:]' '[:lower:]')" \
        != "$(printf '%s' "$ACTUAL" | tr '[:upper:]' '[:lower:]')" ]]; then
    die "checksum NÃO confere para $(basename "$DUMP_FILE") — arquivo corrompido ou adulterado; restore abortado"
  fi
  log "Checksum OK: $(basename "$DUMP_FILE")"
else
  log "Aviso: sem $DUMP_FILE.sha256 ao lado; seguindo sem validação de checksum."
fi

# Dump ilegível (truncado/corrompido) aborta antes de tocar no banco,
# quando há pg_restore no host para conferir o TOC.
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "$DUMP_FILE" >/dev/null \
    || die "pg_restore --list não conseguiu ler $(basename "$DUMP_FILE"); restore abortado"
fi

if [[ "$CONFIRMED" -ne 1 ]]; then
  if [[ -t 0 && -t 2 ]]; then
    printf 'O restore SOBRESCREVE o banco alvo com %s.\n' "$(basename "$DUMP_FILE")" >&2
    printf 'Digite RESTAURAR para confirmar (qualquer outra coisa aborta): ' >&2
    read -r typed || typed=""
    [[ "$typed" == "RESTAURAR" ]] \
      || die "confirmação não digitada; restore abortado sem tocar no banco"
    CONFIRMED=1
  else
    die "restore sobrescreve o banco alvo e exige confirmação explícita: repita com --yes ou RESTORE_CONFIRM=1"
  fi
fi

is_truthy() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|sim) return 0 ;;
    0|false|no|nao|não|"") return 1 ;;
    *) die "valor booleano inválido: '$1' (use 1 ou 0)" ;;
  esac
}

VIA_DOCKER=0
if is_truthy "${RESTORE_VIA_DOCKER_COMPOSE:-0}"; then VIA_DOCKER=1; fi

# Decodifica %XX de um componente de URI (o '+' é literal em userinfo).
urldecode() {
  local s="$1" out="" i c hex
  for ((i = 0; i < ${#s}; i++)); do
    c="${s:i:1}"
    if [[ "$c" == "%" && "${s:i+1:2}" =~ ^[0-9A-Fa-f]{2}$ ]]; then
      hex="${s:i+1:2}"
      # shellcheck disable=SC2059
      out+="$(printf "\\x$hex")"
      i=$((i + 2))
    else
      out+="$c"
    fi
  done
  printf '%s' "$out"
}

# Monta PG_CONN_ARGS (sem senha) a partir de DATABASE_URL ou das PG*.
PG_CONN_ARGS=()
DB_LABEL=""
build_conn_args_from_env() {
  if [[ -n "${DATABASE_URL:-}" ]]; then
    local url="$DATABASE_URL" rest userinfo hostport dbpart query=""
    case "$url" in
      postgresql://*) rest="${url#postgresql://}" ;;
      postgres://*)   rest="${url#postgres://}" ;;
      *) die "DATABASE_URL deve ser uma URI postgres:// ou postgresql:// (ou use as variáveis PG*)" ;;
    esac
    if [[ "$rest" == *"?"* ]]; then
      query="${rest#*\?}"
      rest="${rest%%\?*}"
    fi
    [[ "$rest" == */* ]] || die "DATABASE_URL sem nome do banco (esperado .../nome_do_banco)"
    dbpart="${rest#*/}"
    rest="${rest%%/*}"
    [[ -n "$dbpart" ]] || die "DATABASE_URL sem nome do banco (esperado .../nome_do_banco)"

    userinfo=""
    hostport="$rest"
    if [[ "$rest" == *"@"* ]]; then
      userinfo="${rest%@*}"
      hostport="${rest##*@}"
    fi

    local user="" pass="" host="" port=""
    if [[ -n "$userinfo" ]]; then
      if [[ "$userinfo" == *":"* ]]; then
        user="$(urldecode "${userinfo%%:*}")"
        pass="$(urldecode "${userinfo#*:}")"
      else
        user="$(urldecode "$userinfo")"
      fi
    fi
    if [[ "$hostport" == "["* ]]; then
      host="${hostport%%]*}"
      host="${host#[}"
      local after="${hostport#*]}"
      [[ "$after" == ":"* ]] && port="${after#:}"
    elif [[ "$hostport" == *":"* ]]; then
      host="${hostport%:*}"
      port="${hostport##*:}"
    else
      host="$hostport"
    fi
    host="$(urldecode "$host")"
    local db
    db="$(urldecode "$dbpart")"

    [[ -z "$port" || "$port" =~ ^[0-9]+$ ]] || die "porta inválida na DATABASE_URL"
    [[ -n "$host" ]] && PG_CONN_ARGS+=(-h "$host")
    [[ -n "$port" ]] && PG_CONN_ARGS+=(-p "$port")
    [[ -n "$user" ]] && PG_CONN_ARGS+=(-U "$user")
    PG_CONN_ARGS+=(-d "$db")
    if [[ -n "$pass" ]]; then
      PGPASSWORD="$pass"
      export PGPASSWORD
    fi
    if [[ -n "$query" ]]; then
      local pair key val
      local IFS='&'
      for pair in $query; do
        key="${pair%%=*}"
        val="${pair#*=}"
        if [[ "$key" == "sslmode" ]]; then
          case "$val" in
            disable|allow|prefer|require|verify-ca|verify-full)
              PGSSLMODE="$val"; export PGSSLMODE ;;
            *) die "sslmode inválido na DATABASE_URL: '$val'" ;;
          esac
        fi
      done
      unset IFS
    fi
    DB_LABEL="banco '$db'${host:+ em $host}${port:+:$port}"
  elif [[ -n "${PGDATABASE:-}" ]]; then
    PG_CONN_ARGS+=(-d "$PGDATABASE")
    DB_LABEL="banco '$PGDATABASE'${PGHOST:+ em $PGHOST}${PGPORT:+:$PGPORT}"
  else
    die "defina DATABASE_URL ou as variáveis PG* (no mínimo PGDATABASE), ou use RESTORE_VIA_DOCKER_COMPOSE=1"
  fi
}

RESTORE_FLAGS=(--clean --if-exists --no-owner --no-privileges --single-transaction --exit-on-error)

log "Restore de $(basename "$DUMP_FILE") — o banco alvo será SOBRESCRITO."
if [[ "$VIA_DOCKER" -eq 1 ]]; then
  command -v docker >/dev/null 2>&1 \
    || die "RESTORE_VIA_DOCKER_COMPOSE=1 mas 'docker' não está no PATH"
  COMPOSE_FILE="${DOCKER_COMPOSE_FILE:-docker-compose.prod.yml}"
  if [[ ! -f "$COMPOSE_FILE" ]]; then
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    if [[ -f "$SCRIPT_DIR/../$COMPOSE_FILE" ]]; then
      COMPOSE_FILE="$SCRIPT_DIR/../$COMPOSE_FILE"
    else
      die "arquivo compose não encontrado: $COMPOSE_FILE (rode da raiz do repositório ou defina DOCKER_COMPOSE_FILE)"
    fi
  fi
  COMPOSE_ARGS=(compose -f "$COMPOSE_FILE")
  ENV_FILE="${DOCKER_COMPOSE_ENV_FILE:-}"
  if [[ -z "$ENV_FILE" && -f "$(dirname "$COMPOSE_FILE")/.env.production" ]]; then
    ENV_FILE="$(dirname "$COMPOSE_FILE")/.env.production"
  fi
  [[ -n "$ENV_FILE" ]] && COMPOSE_ARGS+=(--env-file "$ENV_FILE")
  SERVICE="${DOCKER_COMPOSE_POSTGRES_SERVICE:-postgres}"
  PG_USER_DOCKER="${POSTGRES_USER:-tz}"
  PG_DB_DOCKER="${POSTGRES_DB:-tz_store}"
  DB_LABEL="banco '$PG_DB_DOCKER' (serviço '$SERVICE' do compose)"
  log "Alvo: $DB_LABEL via Docker Compose..."
  # O dump entra por stdin; dentro do container o pg_restore lê de stdin.
  docker "${COMPOSE_ARGS[@]}" exec -T "$SERVICE" \
    pg_restore -U "$PG_USER_DOCKER" -d "$PG_DB_DOCKER" "${RESTORE_FLAGS[@]}" \
    < "$DUMP_FILE" \
    || die "pg_restore via Docker Compose falhou (transação revertida; confira se a API está parada e o serviço '$SERVICE' de pé)"
else
  command -v pg_restore >/dev/null 2>&1 \
    || die "'pg_restore' não está no PATH; instale o cliente do Postgres ou use RESTORE_VIA_DOCKER_COMPOSE=1"
  build_conn_args_from_env
  log "Alvo: $DB_LABEL..."
  pg_restore "${PG_CONN_ARGS[@]}" "${RESTORE_FLAGS[@]}" "$DUMP_FILE" \
    || die "pg_restore falhou (transação revertida; confira conexão e se a API está parada)"
fi

log "OK: restore concluído em $DB_LABEL a partir de $(basename "$DUMP_FILE")."
log "Confira a aplicação (health/ready e uma compra de teste) antes de reabrir para clientes."
