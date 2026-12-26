#!/usr/bin/env bash
# TZ Store — backup do Postgres em formato custom (-Fc), com checksum,
# escrita atômica, lock contra execução simultânea e rotação local.
#
# Uso (a partir da raiz do repositório):
#   DATABASE_URL='postgresql://usuario:senha@host:5432/tz_store' \
#     ./scripts/backup-postgres.sh
#   # ou, sem pg_dump no host, via Docker Compose de produção:
#   BACKUP_VIA_DOCKER_COMPOSE=1 ./scripts/backup-postgres.sh
#
# Variáveis:
#   DATABASE_URL                 URI postgres:// ou postgresql:// (preferencial)
#   PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE
#                                alternativa à DATABASE_URL (PGDATABASE é exigido)
#   BACKUP_DIR                   destino (padrão: ./backups)
#   BACKUP_PREFIX                prefixo do arquivo (padrão: tz-store)
#   BACKUP_KEEP_DAYS             apaga backups com mais de N dias (padrão: 14; 0 desliga)
#   BACKUP_KEEP_COUNT            mantém só os N mais recentes (padrão: 14; 0 desliga)
#   BACKUP_VIA_DOCKER_COMPOSE=1  roda pg_dump dentro do serviço postgres do
#                                docker-compose.prod.yml (usa POSTGRES_USER /
#                                POSTGRES_DB, padrões tz / tz_store)
#   DOCKER_COMPOSE_FILE          compose a usar (padrão: docker-compose.prod.yml)
#   DOCKER_COMPOSE_ENV_FILE      --env-file do compose (padrão: .env.production
#                                ao lado do compose, se existir)
#   DOCKER_COMPOSE_POSTGRES_SERVICE  serviço do Postgres (padrão: postgres)
#
# A senha nunca é impressa nem vai na linha de comando do pg_dump:
# a DATABASE_URL é decomposta em PGPASSWORD (ambiente) + host/porta/usuário/banco.
set -euo pipefail
umask 077

log() { printf '%s\n' "$*"; }
die() { printf 'ERRO: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'EOF'
Uso: backup-postgres.sh [--help]

Gera um dump custom (-Fc) do Postgres com timestamp UTC em BACKUP_DIR
(padrão ./backups), checksum .sha256 ao lado, escrita atômica, lock contra
execução simultânea e rotação (BACKUP_KEEP_DAYS / BACKUP_KEEP_COUNT,
padrões 14/14; 0 desliga o critério).

Conexão: DATABASE_URL (URI postgresql://...) ou variáveis PG*
(PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE).
Sem pg_dump no host: BACKUP_VIA_DOCKER_COMPOSE=1 usa o serviço postgres
do docker-compose.prod.yml. Veja a seção Backup do DEPLOY.md.
EOF
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  "") ;;
  *) die "argumento desconhecido: $1 (use --help)" ;;
esac

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_PREFIX="${BACKUP_PREFIX:-tz-store}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
BACKUP_KEEP_COUNT="${BACKUP_KEEP_COUNT:-14}"

[[ "$BACKUP_PREFIX" =~ ^[A-Za-z0-9][A-Za-z0-9._-]*$ ]] \
  || die "BACKUP_PREFIX inválido: '$BACKUP_PREFIX' (use letras, números, '.', '_' ou '-')"
[[ "$BACKUP_KEEP_DAYS" =~ ^[0-9]+$ ]] \
  || die "BACKUP_KEEP_DAYS deve ser um inteiro >= 0 (recebido: '$BACKUP_KEEP_DAYS')"
[[ "$BACKUP_KEEP_COUNT" =~ ^[0-9]+$ ]] \
  || die "BACKUP_KEEP_COUNT deve ser um inteiro >= 0 (recebido: '$BACKUP_KEEP_COUNT')"

is_truthy() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|sim) return 0 ;;
    0|false|no|nao|não|"") return 1 ;;
    *) die "valor booleano inválido: '$1' (use 1 ou 0)" ;;
  esac
}

VIA_DOCKER=0
if is_truthy "${BACKUP_VIA_DOCKER_COMPOSE:-0}"; then VIA_DOCKER=1; fi

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    die "nem sha256sum nem shasum encontrados no PATH"
  fi
}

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
# A senha vai só para PGPASSWORD no ambiente do processo filho.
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
    # query string: só sslmode interessa ao libpq; schema=... (Prisma) é ignorado
    # porque o dump é do banco inteiro.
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
    # PGHOST/PGPORT/PGUSER/PGPASSWORD são lidos pelo libpq do ambiente.
    PG_CONN_ARGS+=(-d "$PGDATABASE")
    DB_LABEL="banco '$PGDATABASE'${PGHOST:+ em $PGHOST}${PGPORT:+:$PGPORT}"
  else
    die "defina DATABASE_URL ou as variáveis PG* (no mínimo PGDATABASE), ou use BACKUP_VIA_DOCKER_COMPOSE=1"
  fi
}

# --- prepara destino e lock -------------------------------------------------
mkdir -p "$BACKUP_DIR" || die "não consegui criar BACKUP_DIR='$BACKUP_DIR'"
# Normaliza para caminho absoluto p/ mensagens e rotação sem ambiguidade.
BACKUP_DIR="$(cd "$BACKUP_DIR" && pwd)"

LOCK_DIR=""
cleanup() {
  [[ -n "${TMP_DUMP:-}" && -f "${TMP_DUMP:-}" ]] && rm -f "$TMP_DUMP"
  [[ -n "${TMP_SUM:-}" && -f "${TMP_SUM:-}" ]] && rm -f "$TMP_SUM"
  [[ -n "$LOCK_DIR" && -d "$LOCK_DIR" ]] && rmdir "$LOCK_DIR" 2>/dev/null || true
}
trap cleanup EXIT

if command -v flock >/dev/null 2>&1; then
  exec 9>"$BACKUP_DIR/.backup.lock"
  if ! flock -n 9; then
    die "outro backup já está em execução (lock em $BACKUP_DIR/.backup.lock)"
  fi
else
  LOCK_CANDIDATE="$BACKUP_DIR/.backup.lock.d"
  if ! mkdir "$LOCK_CANDIDATE" 2>/dev/null; then
    die "outro backup já está em execução (lock em $LOCK_CANDIDATE; se for resíduo de processo morto, remova o diretório)"
  fi
  # Só registra p/ cleanup depois de adquirir — nunca apagar lock alheio.
  LOCK_DIR="$LOCK_CANDIDATE"
fi

# --- monta o comando do dump ------------------------------------------------
TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILENAME="${BACKUP_PREFIX}-${TIMESTAMP}.dump"
FINAL_PATH="$BACKUP_DIR/$FILENAME"
# Mesmo segundo + mesmo prefixo: não sobrescreve um backup existente.
if [[ -e "$FINAL_PATH" ]]; then
  FILENAME="${BACKUP_PREFIX}-${TIMESTAMP}-$$.dump"
  FINAL_PATH="$BACKUP_DIR/$FILENAME"
fi
TMP_DUMP="$BACKUP_DIR/.${FILENAME}.tmp.$$"
TMP_SUM="$BACKUP_DIR/.${FILENAME}.sha256.tmp.$$"

if [[ "$VIA_DOCKER" -eq 1 ]]; then
  command -v docker >/dev/null 2>&1 \
    || die "BACKUP_VIA_DOCKER_COMPOSE=1 mas 'docker' não está no PATH"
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
  log "Backup de $DB_LABEL via Docker Compose..."
  # Dentro do container a conexão local não expõe senha na linha de comando.
  docker "${COMPOSE_ARGS[@]}" exec -T "$SERVICE" \
    pg_dump -U "$PG_USER_DOCKER" -d "$PG_DB_DOCKER" -Fc > "$TMP_DUMP" \
    || die "pg_dump via Docker Compose falhou (o serviço '$SERVICE' está de pé?)"
else
  command -v pg_dump >/dev/null 2>&1 \
    || die "'pg_dump' não está no PATH; instale o cliente do Postgres ou use BACKUP_VIA_DOCKER_COMPOSE=1"
  build_conn_args_from_env
  log "Backup de $DB_LABEL..."
  pg_dump "${PG_CONN_ARGS[@]}" -Fc > "$TMP_DUMP" \
    || die "pg_dump falhou (confira host/porta/usuário/senha — nada foi gravado)"
fi

[[ -s "$TMP_DUMP" ]] || die "pg_dump gerou arquivo vazio; backup abortado"
# Confere que o dump é legível (TOC do formato custom) antes de publicar:
# backup que o pg_restore não abre não é backup.
if command -v pg_restore >/dev/null 2>&1; then
  pg_restore --list "$TMP_DUMP" >/dev/null \
    || die "pg_restore --list não conseguiu ler o dump gerado; backup abortado"
else
  log "Aviso: pg_restore não está no host; legibilidade do dump não conferida aqui (checksum segue gerado)."
fi
chmod 600 "$TMP_DUMP"

HASH="$(sha256_of "$TMP_DUMP")"
printf '%s  %s\n' "$HASH" "$FILENAME" > "$TMP_SUM"
chmod 600 "$TMP_SUM"

# Publicação atômica: o .dump só aparece completo; o checksum vem em seguida.
mv "$TMP_DUMP" "$FINAL_PATH"
TMP_DUMP=""
mv "$TMP_SUM" "$FINAL_PATH.sha256"
TMP_SUM=""

SIZE="$(wc -c < "$FINAL_PATH" | tr -d ' ')"
log "OK: $FINAL_PATH ($SIZE bytes)"
log "Checksum: $FINAL_PATH.sha256"

# --- rotação ----------------------------------------------------------------
# Apaga um backup antigo quando ele estoura a idade OU a quantidade mantida.
# O backup recém-criado nunca é apagado nesta execução. 0 desliga o critério.
rotate() {
  if [[ "$BACKUP_KEEP_DAYS" -eq 0 && "$BACKUP_KEEP_COUNT" -eq 0 ]]; then
    return 0
  fi
  local now cutoff
  now="$(date +%s)"
  cutoff=$((now - BACKUP_KEEP_DAYS * 86400))

  # Mais recentes primeiro (nomes gerados por nós não têm espaços).
  local files=()
  local f
  while IFS= read -r f; do
    [[ -n "$f" ]] && files+=("$f")
  done < <(ls -1t "$BACKUP_DIR/${BACKUP_PREFIX}-"*.dump 2>/dev/null || true)

  local rank=0 removed=0 mtime
  for f in "${files[@]+"${files[@]}"}"; do
    rank=$((rank + 1))
    [[ "$f" == "$FINAL_PATH" ]] && continue
    mtime="$(stat -c %Y "$f" 2>/dev/null || stat -f %m "$f" 2>/dev/null || echo "$now")"
    if { [[ "$BACKUP_KEEP_DAYS" -gt 0 ]] && [[ "$mtime" -lt "$cutoff" ]]; } \
       || { [[ "$BACKUP_KEEP_COUNT" -gt 0 ]] && [[ "$rank" -gt "$BACKUP_KEEP_COUNT" ]]; }; then
      rm -f "$f" "$f.sha256"
      removed=$((removed + 1))
      log "Rotação: removido $(basename "$f")"
    fi
  done
  if [[ "$removed" -gt 0 ]]; then
    log "Rotação: $removed backup(s) antigo(s) removido(s) (manter ${BACKUP_KEEP_DAYS}d / ${BACKUP_KEEP_COUNT} arquivos; 0 = sem limite no critério)."
  fi
}
rotate

log "Lembrete: copie o backup para fora desta máquina — backup só local não protege contra perda do servidor."
