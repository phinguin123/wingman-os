#!/usr/bin/env bash
# Wingman OS bootstrap: generates .env, Synapse config, bridge configs, appservice
# registrations (incl. double puppeting) and boots the stack. Safe to re-run: existing
# secrets and generated files are kept, only missing pieces are created.
#
#   ./scripts/setup.sh                    interactive
#   ./scripts/setup.sh --non-interactive  use defaults / existing .env / environment
#   ./scripts/setup.sh --no-start         generate files only, don't boot containers
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
DATA="$ROOT/data"
ENV_FILE="$ROOT/.env"

IG_IMAGE="dock.mau.dev/mautrix/meta:ig-latest"
DC_IMAGE="dock.mau.dev/mautrix/discord:latest"
SYNAPSE_IMAGE="matrixdotorg/synapse:latest"
HELPER_IMAGE="alpine:3.20"
CADDY_IMAGE="caddy:2-alpine"

INTERACTIVE=1
START=1
for arg in "$@"; do
  case "$arg" in
    --non-interactive|-y) INTERACTIVE=0 ;;
    --no-start) START=0 ;;
    -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done
[[ -t 0 ]] || INTERACTIVE=0

c_bold=$'\e[1m'; c_dim=$'\e[2m'; c_green=$'\e[32m'; c_yellow=$'\e[33m'; c_red=$'\e[31m'; c_off=$'\e[0m'
say()  { printf '%s==>%s %s\n' "$c_green" "$c_off" "$*"; }
warn() { printf '%s!!%s  %s\n' "$c_yellow" "$c_off" "$*"; }
die()  { printf '%sxx%s  %s\n' "$c_red" "$c_off" "$*" >&2; exit 1; }

# ------------------------------------------------------------------ preflight
command -v docker >/dev/null || die "docker is not installed (see docs/DEPLOYMENT.md step 3)"
docker compose version >/dev/null 2>&1 || die "docker compose v2 plugin is missing"
command -v openssl >/dev/null || die "openssl is required"
arch="$(uname -m)"
[[ "$arch" == "aarch64" || "$arch" == "arm64" ]] || warn "This host is $arch, not arm64. The compose file pins linux/arm64 images."

# ------------------------------------------------------------------ .env handling
declare -A CFG
if [[ -f "$ENV_FILE" ]]; then
  say "Reusing existing .env (missing values will be generated)"
  while IFS= read -r line; do
    [[ "$line" =~ ^[[:space:]]*# || -z "${line// }" ]] && continue
    key="${line%%=*}"; val="${line#*=}"
    val="${val#\'}"; val="${val%\'}"
    CFG["$key"]="$val"
  done < "$ENV_FILE"
fi

rand_hex() { openssl rand -hex "$1"; }
rand_pin() { printf '%06d' "$(( $(od -An -N4 -tu4 /dev/urandom) % 1000000 ))"; }

# get KEY DEFAULT [secret] -> existing .env value, else env var, else prompt / default
get() {
  local key="$1" def="$2" secret="${3:-}" cur val
  cur="${CFG[$key]:-${!key:-}}"
  if [[ -n "$cur" ]]; then CFG["$key"]="$cur"; return; fi
  if (( INTERACTIVE )); then
    if [[ -n "$secret" ]]; then
      local hint="skip"; [[ -n "$def" ]] && hint="auto-generate"
      read -rsp "  $key ${c_dim}(hidden, enter = $hint)${c_off}: " val; echo
    else
      read -rp "  $key ${c_dim}[$def]${c_off}: " val
    fi
    CFG["$key"]="${val:-$def}"
  else
    CFG["$key"]="$def"
  fi
}

say "Configuration ${c_dim}(press enter to accept defaults)${c_off}"
get MATRIX_SERVER_NAME "wingman.local"
get MATRIX_ADMIN_USER "admin"
get MATRIX_ADMIN_PASSWORD "$(rand_hex 16)" secret
get POSTGRES_USER "wingman"
get POSTGRES_PASSWORD "$(rand_hex 24)"
get DASHBOARD_PIN "$(rand_pin)" secret
get SESSION_SECRET "$(rand_hex 32)"
get ANTHROPIC_API_KEY "" secret
get TELEGRAM_BOT_TOKEN "" secret
get TELEGRAM_ADMIN_CHAT_ID ""
get INITIAL_MONTHLY_CAP_USD "30"
get INITIAL_USD_KRW_RATE "1400"
get APP_BIND "127.0.0.1"
get APP_PORT "3000"
get WINGMAN_DOMAIN "" # e.g. wingman.example.com -> enables Caddy + HTTPS
CFG[SYNAPSE_REGISTRATION_SECRET]="${CFG[SYNAPSE_REGISTRATION_SECRET]:-$(rand_hex 32)}"
CFG[SYNAPSE_MACAROON_SECRET]="${CFG[SYNAPSE_MACAROON_SECRET]:-$(rand_hex 32)}"
CFG[SYNAPSE_FORM_SECRET]="${CFG[SYNAPSE_FORM_SECRET]:-$(rand_hex 32)}"
CFG[DOUBLEPUPPET_AS_TOKEN]="${CFG[DOUBLEPUPPET_AS_TOKEN]:-$(rand_hex 32)}"
CFG[DOUBLEPUPPET_HS_TOKEN]="${CFG[DOUBLEPUPPET_HS_TOKEN]:-$(rand_hex 32)}"

[[ "${CFG[POSTGRES_PASSWORD]}" =~ ^[A-Za-z0-9_-]+$ ]] || die "POSTGRES_PASSWORD must be URL-safe (letters, digits, _ -)"
[[ "${CFG[MATRIX_ADMIN_USER]}" =~ ^[a-z0-9._=-]+$ ]] || die "MATRIX_ADMIN_USER must be lowercase letters/digits/._=-"

if [[ -n "${CFG[WINGMAN_DOMAIN]}" ]]; then
  get CADDY_BASIC_AUTH_USER "wingman"
  if [[ -z "${CFG[CADDY_BASIC_AUTH_HASH]:-}" ]]; then
    pw="${CADDY_BASIC_AUTH_PASSWORD:-}"
    if [[ -z "$pw" ]] && (( INTERACTIVE )); then read -rsp "  Caddy basic-auth password (enter = random): " pw; echo; fi
    if [[ -z "$pw" ]]; then pw="$(rand_hex 12)"; CFG[CADDY_BASIC_AUTH_PASSWORD_PLAIN_ONCE]="$pw"; fi
    CFG[CADDY_BASIC_AUTH_HASH]="$(docker run --rm "$CADDY_IMAGE" caddy hash-password --plaintext "$pw")"
  fi
  CFG[COMPOSE_PROFILES]="caddy"
  CFG[COOKIE_SECURE]="1"
  CFG[PUBLIC_DASHBOARD_URL]="https://${CFG[WINGMAN_DOMAIN]}"
else
  CFG[COMPOSE_PROFILES]="${CFG[COMPOSE_PROFILES]:-}"
  CFG[COOKIE_SECURE]="${CFG[COOKIE_SECURE]:-0}"
fi

S="${CFG[MATRIX_SERVER_NAME]}"
ADMIN_MXID="@${CFG[MATRIX_ADMIN_USER]}:$S"
S_RE="${S//./\\.}" # regex-escaped server name for the double-puppet namespace
PG_USER="${CFG[POSTGRES_USER]}"; PG_PASS="${CFG[POSTGRES_PASSWORD]}"

ENV_KEYS=(MATRIX_SERVER_NAME MATRIX_ADMIN_USER MATRIX_ADMIN_PASSWORD POSTGRES_USER POSTGRES_PASSWORD
  DASHBOARD_PIN SESSION_SECRET ANTHROPIC_API_KEY TELEGRAM_BOT_TOKEN TELEGRAM_ADMIN_CHAT_ID
  INITIAL_MONTHLY_CAP_USD INITIAL_USD_KRW_RATE APP_BIND APP_PORT WINGMAN_DOMAIN
  CADDY_BASIC_AUTH_USER CADDY_BASIC_AUTH_HASH COMPOSE_PROFILES COOKIE_SECURE PUBLIC_DASHBOARD_URL
  SYNAPSE_REGISTRATION_SECRET SYNAPSE_MACAROON_SECRET SYNAPSE_FORM_SECRET
  DOUBLEPUPPET_AS_TOKEN DOUBLEPUPPET_HS_TOKEN)

write_env() {
  local tmp key known; tmp="$(mktemp "$ROOT/.env.XXXXXX")"
  {
    echo "# Generated by scripts/setup.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). Keep this file private (chmod 600)."
    echo "# Values are single-quoted so docker compose never interpolates \$ inside them."
    for key in "${ENV_KEYS[@]}"; do
      printf "%s='%s'\n" "$key" "${CFG[$key]:-}"
    done
    # keep anything else you added by hand (e.g. SYNAPSE_PORT / ELEMENT_PORT overrides)
    for key in "${!CFG[@]}"; do
      known=0
      for k in "${ENV_KEYS[@]}" CADDY_BASIC_AUTH_PASSWORD_PLAIN_ONCE; do [[ "$k" == "$key" ]] && known=1 && break; done
      (( known )) || printf "%s='%s'\n" "$key" "${CFG[$key]}"
    done
  } > "$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$ENV_FILE"
}
write_env
say "Wrote .env (chmod 600)"

# ------------------------------------------------------------------ file helpers
# data/ subdirectories end up owned by container UIDs (991 synapse, 1337 bridges),
# so every write goes through a throwaway root container instead of sudo.
mkdir -p "$DATA"
as_root() { docker run --rm -i -v "$DATA:/data" "$HELPER_IMAGE" sh -c "$1"; }
# put FILE(relative to data/) OWNER(uid:gid) MODE  < content
put() { as_root "mkdir -p \"\$(dirname /data/$1)\" && cat > /data/$1 && chown $2 /data/$1 && chmod $3 /data/$1"; }
exists() { as_root "test -e /data/$1"; }

as_root "mkdir -p /data/synapse/appservices /data/bridges/instagram /data/bridges/discord /data/element"

# ------------------------------------------------------------------ synapse
if ! exists "synapse/$S.signing.key"; then
  say "Generating Synapse signing key + log config for $S"
  docker run --rm -v "$DATA/synapse:/data" -e SYNAPSE_SERVER_NAME="$S" -e SYNAPSE_REPORT_STATS=no \
    "$SYNAPSE_IMAGE" generate >/dev/null
  as_root "mv /data/synapse/homeserver.yaml /data/synapse/homeserver.generated.yaml 2>/dev/null || true"
fi

say "Writing Synapse homeserver.yaml (private, non-federated, registration off)"
put synapse/homeserver.yaml 991:991 600 <<YAML
# Managed by scripts/setup.sh. Private, local-only homeserver for the bridges.
server_name: "$S"
pid_file: /data/homeserver.pid
public_baseurl: "http://localhost:8008/"
serve_server_wellknown: false

listeners:
  - port: 8008
    tls: false
    type: http
    x_forwarded: true
    bind_addresses: ["0.0.0.0"]
    resources:
      - names: [client]
        compress: false

database:
  name: psycopg2
  args:
    user: "$PG_USER"
    password: "$PG_PASS"
    dbname: synapse
    host: postgres
    port: 5432
    cp_min: 2
    cp_max: 10

log_config: "/data/$S.log.config"
media_store_path: /data/media_store
max_upload_size: 100M
signing_key_path: "/data/$S.signing.key"
registration_shared_secret: "${CFG[SYNAPSE_REGISTRATION_SECRET]}"
macaroon_secret_key: "${CFG[SYNAPSE_MACAROON_SECRET]}"
form_secret: "${CFG[SYNAPSE_FORM_SECRET]}"
report_stats: false

# Locked down: nobody signs up, nothing federates.
enable_registration: false
allow_guest_access: false
federation_domain_whitelist: []
allow_public_rooms_over_federation: false
allow_public_rooms_without_auth: false
trusted_key_servers: []
suppress_key_server_warning: true
presence:
  enabled: false
url_preview_enabled: false
user_directory:
  enabled: true
  search_all_users: false

# Bridges + the modern appservice double-puppeting registration.
app_service_config_files:
  - /data/appservices/instagram.yaml
  - /data/appservices/discord.yaml
  - /data/appservices/doublepuppet.yaml
YAML

# Double puppeting (appservice method): a URL-less appservice whose token may act as
# any local user. Bridges use it to post my phone / PC messages as my real Matrix user.
say "Writing double-puppeting appservice registration"
put synapse/appservices/doublepuppet.yaml 991:991 600 <<YAML
id: doublepuppet
url: null
as_token: "${CFG[DOUBLEPUPPET_AS_TOKEN]}"
hs_token: "${CFG[DOUBLEPUPPET_HS_TOKEN]}"
sender_localpart: "doublepuppet_$(rand_hex 6)"
rate_limited: false
namespaces:
  users:
    - regex: '@.*:$S_RE'
      exclusive: false
YAML

# ------------------------------------------------------------------ bridges
yq_in() { # yq_in IMAGE DIR EXPR  (yq ships inside the mautrix images)
  docker run --rm -v "$DATA/bridges/$2:/data" \
    -e S="$S" -e ADMIN="$ADMIN_MXID" -e DBURI="$4" -e DPTOKEN="as_token:${CFG[DOUBLEPUPPET_AS_TOKEN]}" \
    --entrypoint yq "$1" -i "$3" /data/config.yaml
}

bridge_setup() { # bridge_setup NAME IMAGE SERVICE PORT DBNAME
  local name="$1" image="$2" svc="$3" port="$4" db="$5"
  local dburi="postgres://$PG_USER:$PG_PASS@postgres/$db?sslmode=disable"
  if ! exists "bridges/$name/config.yaml"; then
    say "Generating default $name bridge config"
    docker run --rm -v "$DATA/bridges/$name:/data" "$image" >/dev/null || true
    exists "bridges/$name/config.yaml" || die "$name bridge did not produce config.yaml"
  fi
  local fmt
  fmt="$(docker run --rm -v "$DATA/bridges/$name:/data" --entrypoint yq "$image" '.double_puppet | type' /data/config.yaml)"
  say "Patching $name config ($([[ "$fmt" == "!!map" ]] && echo bridgev2 || echo legacy) format)"

  # common
  yq_in "$image" "$name" "
    .homeserver.address = \"http://synapse:8008\" |
    .homeserver.domain = strenv(S) |
    .appservice.address = \"http://$svc:$port\" |
    .appservice.hostname = \"0.0.0.0\" |
    .appservice.port = $port |
    .bridge.permissions = {\"*\": \"relay\"} |
    .bridge.permissions[strenv(S)] = \"user\" |
    .bridge.permissions[strenv(ADMIN)] = \"admin\"
  " "$dburi"

  if [[ "$fmt" == "!!map" ]]; then
    # bridgev2 (mautrix-meta ig-*)
    yq_in "$image" "$name" "
      .database.type = \"postgres\" |
      .database.uri = strenv(DBURI) |
      .double_puppet.servers = {} |
      .double_puppet.allow_discovery = false |
      .double_puppet.secrets = {} |
      .double_puppet.secrets[strenv(S)] = strenv(DPTOKEN) |
      .encryption.allow = false |
      .encryption.default = false |
      .encryption.require = false |
      .backfill.enabled = true |
      .backfill.max_initial_messages = 2000 |
      .backfill.max_catchup_messages = 1000 |
      .backfill.queue.enabled = false
    " "$dburi"
    # Note: backward backfill (the queue) needs a homeserver with batch sending, which Synapse lacks,
    # so history is only fetched when a chat is first bridged, up to max_initial_messages.
  else
    # legacy config (mautrix-discord)
    yq_in "$image" "$name" "
      .appservice.database.type = \"postgres\" |
      .appservice.database.uri = strenv(DBURI) |
      .bridge.double_puppet_server_map = {} |
      .bridge.double_puppet_allow_discovery = false |
      .bridge.login_shared_secret_map = {} |
      .bridge.login_shared_secret_map[strenv(S)] = strenv(DPTOKEN) |
      .bridge.encryption.allow = false |
      .bridge.encryption.default = false |
      .bridge.startup_private_channel_create_limit = 25 |
      .bridge.backfill.forward_limits.initial.dm = 5000 |
      .bridge.backfill.forward_limits.missed.dm = -1
    " "$dburi"
  fi

  if ! exists "bridges/$name/registration.yaml"; then
    say "Generating $name appservice registration"
    docker run --rm -v "$DATA/bridges/$name:/data" "$image" >/dev/null || true
    exists "bridges/$name/registration.yaml" || die "$name bridge did not produce registration.yaml"
  fi
  as_root "cp /data/bridges/$name/registration.yaml /data/synapse/appservices/$name.yaml && chown 991:991 /data/synapse/appservices/$name.yaml && chmod 600 /data/synapse/appservices/$name.yaml"
}

bridge_setup instagram "$IG_IMAGE" mautrix-instagram 29330 mautrix_instagram
bridge_setup discord "$DC_IMAGE" mautrix-discord 29334 mautrix_discord

# ------------------------------------------------------------------ element (one-time bridge login UI)
put element/config.json 0:0 644 <<JSON
{
  "default_server_config": { "m.homeserver": { "base_url": "http://localhost:8008", "server_name": "$S" } },
  "disable_custom_urls": true,
  "disable_guests": true,
  "disable_3pid_login": true,
  "brand": "Wingman Matrix",
  "show_labs_settings": false,
  "default_theme": "dark",
  "room_directory": { "servers": ["$S"] }
}
JSON

as_root "chown -R 991:991 /data/synapse"
say "All configs generated under data/ (gitignored)"

(( START )) || { say "--no-start given: done."; exit 0; }

# ------------------------------------------------------------------ boot
wait_healthy() { # wait_healthy SERVICE TIMEOUT
  local svc="$1" t="${2:-180}" i=0 state
  printf '    waiting for %s ' "$svc"
  while (( i < t )); do
    state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$(docker compose ps -q "$svc")" 2>/dev/null || true)"
    [[ "$state" == "healthy" ]] && { echo " ok"; return 0; }
    printf '.'; sleep 3; i=$((i + 3))
  done
  echo; die "$svc did not become healthy (docker compose logs $svc)"
}

say "Starting postgres"
docker compose up -d postgres
wait_healthy postgres 120
for db in synapse mautrix_instagram mautrix_discord wingman; do
  if [[ -z "$(docker compose exec -T postgres psql -U "$PG_USER" -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='$db'")" ]]; then
    if [[ "$db" == "synapse" ]]; then
      docker compose exec -T postgres psql -U "$PG_USER" -d postgres -c "CREATE DATABASE synapse ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0" >/dev/null
    else
      docker compose exec -T postgres psql -U "$PG_USER" -d postgres -c "CREATE DATABASE $db" >/dev/null
    fi
    say "Created database $db"
  fi
done

say "Starting synapse"
docker compose up -d synapse
wait_healthy synapse 240

say "Registering Matrix admin user $ADMIN_MXID"
if out="$(docker compose exec -T synapse register_new_matrix_user -c /data/homeserver.yaml \
      -u "${CFG[MATRIX_ADMIN_USER]}" -p "${CFG[MATRIX_ADMIN_PASSWORD]}" -a http://localhost:8008 2>&1)"; then
  say "Admin user created"
elif grep -qi "taken\|in use\|exists" <<<"$out"; then
  say "Admin user already exists"
else
  echo "$out"; die "Could not register the admin user"
fi

say "Building and starting the full stack (first build takes a few minutes on ARM)"
docker compose up -d --build

cat <<DONE

${c_bold}Wingman OS is up.${c_off}

  Dashboard PIN ........ ${CFG[DASHBOARD_PIN]}
  Matrix login ......... ${CFG[MATRIX_ADMIN_USER]} / (MATRIX_ADMIN_PASSWORD in .env)
$( [[ -n "${CFG[CADDY_BASIC_AUTH_PASSWORD_PLAIN_ONCE]:-}" ]] && echo "  Caddy basic auth ..... ${CFG[CADDY_BASIC_AUTH_USER]} / ${CFG[CADDY_BASIC_AUTH_PASSWORD_PLAIN_ONCE]}  (shown once, only the hash is stored)" )

Next steps (docs/DEPLOYMENT.md, step 6):
  1. From your laptop:  ssh -L 8088:localhost:8088 -L 8008:localhost:8008 -L 3000:localhost:3000 ubuntu@<server-ip>
  2. Open http://localhost:8088 (Element), sign in as ${CFG[MATRIX_ADMIN_USER]}
  3. Start a chat with @instagrambot:$S -> send: login
     Start a chat with @discordbot:$S   -> send: login   (scan the QR with the Discord app)
  4. Open the dashboard: ${CFG[PUBLIC_DASHBOARD_URL]:-http://localhost:3000}
DONE
