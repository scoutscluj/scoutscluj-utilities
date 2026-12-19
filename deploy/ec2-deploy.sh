#!/usr/bin/env bash
set -Eeuo pipefail

: "${AWS_REGION:?AWS_REGION is required}"
: "${API_IMAGE:?API_IMAGE is required}"
: "${WEB_IMAGE:?WEB_IMAGE is required}"
: "${APP_SECRET_NAME:?APP_SECRET_NAME is required}"
: "${DATABASE_SECRET_NAME:?DATABASE_SECRET_NAME is required}"
: "${DATABASE_ENDPOINT:?DATABASE_ENDPOINT is required}"
: "${PAYMENT_CONFIG_KMS_KEY_ID:?PAYMENT_CONFIG_KMS_KEY_ID is required}"

DB_NAME="${DB_NAME:-scoutscluj_utilities}"
LOG_GROUP_PREFIX="${LOG_GROUP_PREFIX:-/scoutscluj/production}"
API_LOG_GROUP="${API_LOG_GROUP:-${LOG_GROUP_PREFIX}/api}"
WEB_LOG_GROUP="${WEB_LOG_GROUP:-${LOG_GROUP_PREFIX}/web}"
CADDY_LOG_GROUP="${CADDY_LOG_GROUP:-${LOG_GROUP_PREFIX}/caddy}"
RUNTIME_DIR="/opt/scoutscluj/runtime"
API_ENV_FILE="${RUNTIME_DIR}/api.env"
WEB_ENV_FILE="${RUNTIME_DIR}/web.env"
CADDYFILE="/opt/scoutscluj/Caddyfile"
CADDY_DATA_DIR="/opt/scoutscluj/caddy/data"
CADDY_CONFIG_DIR="/opt/scoutscluj/caddy/config"

mkdir -p "${RUNTIME_DIR}" "${CADDY_DATA_DIR}" "${CADDY_CONFIG_DIR}"
chmod 700 "${RUNTIME_DIR}"

require_command() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "Missing required command: $1" >&2
    exit 1
  fi
}

secret_value() {
  local secret_json="$1"
  local key="$2"

  jq -r --arg key "${key}" '.[$key] // empty' <<<"${secret_json}"
}

write_env_value() {
  local file="$1"
  local key="$2"
  local value="$3"

  printf "%s=%s\n" "${key}" "${value}" >>"${file}"
}

origin_host() {
  local origin="$1"

  origin="${origin#http://}"
  origin="${origin#https://}"
  origin="${origin%%/*}"

  printf "%s" "${origin}"
}

write_caddyfile() {
  local app_host_name="$1"

  cat >"${CADDYFILE}" <<EOF
{
	email admin@scoutscluj.ro
}

${app_host_name} {
	encode zstd gzip
	@private_registration path /activitati/*/inscriere/* /api/activity-registrations/*/personal/*
	log_skip @private_registration

	log {
		output stdout
		format filter {
			wrap json
			fields {
				request>uri query {
					delete access_token
					delete code
					delete id_token
					delete refresh_token
					delete state
					delete token
				}
				request>headers>Authorization delete
				request>headers>Verification-Token delete
				request>headers>X-Registration-Token delete
				request>headers>Referer delete
				request>headers>Cookie delete
				request>headers>Proxy-Authorization delete
				request>headers>Set-Cookie delete
				request>headers>X-Mcp-Flow delete
				resp_headers>Location delete
				resp_headers>Set-Cookie delete
			}
		}
	}

	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "DENY"
		Referrer-Policy "strict-origin-when-cross-origin"
	}

	reverse_proxy /.well-known/oauth-authorization-server 127.0.0.1:3000
	reverse_proxy /.well-known/oauth-protected-resource/api/mcp 127.0.0.1:3000
	reverse_proxy /api/* 127.0.0.1:3000
	reverse_proxy 127.0.0.1:3001
}
EOF
}

restart_caddy() {
  local app_host_name="$1"

  write_caddyfile "${app_host_name}"
  docker pull caddy:2 || true
  docker rm -f scoutscluj-caddy >/dev/null 2>&1 || true

  docker run -d \
    --name scoutscluj-caddy \
    --restart unless-stopped \
    --network host \
    --log-driver awslogs \
    --log-opt "awslogs-region=${AWS_REGION}" \
    --log-opt "awslogs-group=${CADDY_LOG_GROUP}" \
    --log-opt awslogs-stream=scoutscluj-caddy \
    --log-opt mode=non-blocking \
    --log-opt max-buffer-size=4m \
    -v "${CADDYFILE}:/etc/caddy/Caddyfile:ro" \
    -v "${CADDY_DATA_DIR}:/data" \
    -v "${CADDY_CONFIG_DIR}:/config" \
    caddy:2
}

print_container_logs() {
  local container_name="$1"
  local log_group="$2"

  if docker logs --tail 200 "${container_name}" >&2; then
    return
  fi

  echo "Docker logs are unavailable for ${container_name}; tailing CloudWatch ${log_group}." >&2
  aws logs tail "${log_group}" \
    --region "${AWS_REGION}" \
    --since 10m \
    --format short >&2 || true
}

require_command aws
require_command docker
require_command jq
require_command curl

APP_SECRET_JSON="$(aws secretsmanager get-secret-value \
  --region "${AWS_REGION}" \
  --secret-id "${APP_SECRET_NAME}" \
  --query SecretString \
  --output text)"
DATABASE_SECRET_JSON="$(aws secretsmanager get-secret-value \
  --region "${AWS_REGION}" \
  --secret-id "${DATABASE_SECRET_NAME}" \
  --query SecretString \
  --output text)"

DB_USER="$(secret_value "${DATABASE_SECRET_JSON}" username)"
DB_PASSWORD="$(secret_value "${DATABASE_SECRET_JSON}" password)"

if [[ -z "${DB_USER}" || -z "${DB_PASSWORD}" ]]; then
  echo "Database secret must contain username and password." >&2
  exit 1
fi

DATABASE_URL="postgresql://${DB_USER}:${DB_PASSWORD}@${DATABASE_ENDPOINT}:5432/${DB_NAME}?sslmode=require"

AUTH_SESSION_SECRET="$(secret_value "${APP_SECRET_JSON}" AUTH_SESSION_SECRET)"
ORGO_OAUTH_BASE_URL="$(secret_value "${APP_SECRET_JSON}" ORGO_OAUTH_BASE_URL)"
ORGO_OAUTH_CLIENT_ID="$(secret_value "${APP_SECRET_JSON}" ORGO_OAUTH_CLIENT_ID)"
ORGO_OAUTH_CLIENT_SECRET="$(secret_value "${APP_SECRET_JSON}" ORGO_OAUTH_CLIENT_SECRET)"
ORGO_OAUTH_REDIRECT_URI="$(secret_value "${APP_SECRET_JSON}" ORGO_OAUTH_REDIRECT_URI)"
ORGO_API_TOKEN="$(secret_value "${APP_SECRET_JSON}" ORGO_API_TOKEN)"
ORGO_LOCAL_CENTER_ID="$(secret_value "${APP_SECRET_JSON}" ORGO_LOCAL_CENTER_ID)"
ORGO_LOCAL_CENTER_NAME="$(secret_value "${APP_SECRET_JSON}" ORGO_LOCAL_CENTER_NAME)"
ORGO_ACTIVE_STATUS="$(secret_value "${APP_SECRET_JSON}" ORGO_ACTIVE_STATUS)"
PUBLIC_API_BASE_URL="$(secret_value "${APP_SECRET_JSON}" PUBLIC_API_BASE_URL)"
# Docker env-files require one physical line; the API reconstructs literal \n.
NETOPIA_IPN_PUBLIC_KEY="$(jq -r '.NETOPIA_IPN_PUBLIC_KEY // "" | gsub("\r\n"; "\n") | gsub("\n"; "\\n")' <<<"${APP_SECRET_JSON}")"
if [[ -z "${NETOPIA_IPN_PUBLIC_KEY}" ]]; then
  echo "Application secret must contain NETOPIA_IPN_PUBLIC_KEY." >&2
  exit 1
fi
PUBLIC_APP_VERSION="$(secret_value "${APP_SECRET_JSON}" PUBLIC_APP_VERSION)"
PUBLIC_COMMIT_HASH="$(secret_value "${APP_SECRET_JSON}" PUBLIC_COMMIT_HASH)"
WEB_ORIGIN="$(secret_value "${APP_SECRET_JSON}" WEB_ORIGIN)"
# Public OAuth clients only. The application secret can disable MCP or replace the allowlist.
MCP_ENABLED="$(jq -r 'if .MCP_ENABLED == null then "" else (.MCP_ENABLED | tostring) end' <<<"${APP_SECRET_JSON}")"
if [[ -z "${MCP_ENABLED}" && "${WEB_ORIGIN%/}" == "https://resurse.scoutscluj.ro" ]]; then
  MCP_ENABLED=true
fi
MCP_CLIENTS="$(jq -c '.MCP_CLIENTS // [{"id":"chatgpt","name":"ChatGPT","redirect":"https://chatgpt.com/connector_platform_oauth_redirect"},{"id":"claude","name":"Claude","redirect":"https://claude.ai/api/mcp/auth_callback"},{"id":"codex","name":"Codex","redirect":"http://127.0.0.1/callback"}]' <<<"${APP_SECRET_JSON}")"
WEB_ORIGINS="$(secret_value "${APP_SECRET_JSON}" WEB_ORIGINS)"
VAPID_PUBLIC_KEY="$(secret_value "${APP_SECRET_JSON}" VAPID_PUBLIC_KEY)"
VAPID_PRIVATE_KEY="$(secret_value "${APP_SECRET_JSON}" VAPID_PRIVATE_KEY)"
VAPID_SUBJECT="$(secret_value "${APP_SECRET_JSON}" VAPID_SUBJECT)"
FINANCE_GMAIL_CLIENT_ID="$(secret_value "${APP_SECRET_JSON}" FINANCE_GMAIL_CLIENT_ID)"
FINANCE_GMAIL_CLIENT_SECRET="$(secret_value "${APP_SECRET_JSON}" FINANCE_GMAIL_CLIENT_SECRET)"
FINANCE_GMAIL_REFRESH_TOKEN="$(secret_value "${APP_SECRET_JSON}" FINANCE_GMAIL_REFRESH_TOKEN)"
FINANCE_GMAIL_SENDER_EMAIL="$(secret_value "${APP_SECRET_JSON}" FINANCE_GMAIL_SENDER_EMAIL)"
KEEZ_DOCUMENT_EMAIL_EXPECTED_SENDER="$(secret_value "${APP_SECRET_JSON}" KEEZ_DOCUMENT_EMAIL_EXPECTED_SENDER)"
KEEZ_DOCUMENT_EMAIL_RECIPIENT="$(secret_value "${APP_SECRET_JSON}" KEEZ_DOCUMENT_EMAIL_RECIPIENT)"

PUBLIC_APP_VERSION="${PUBLIC_APP_VERSION:-${APP_VERSION:-0.0.0}}"
PUBLIC_COMMIT_HASH="${PUBLIC_COMMIT_HASH:-${GITHUB_SHA:-unknown}}"
VAPID_SUBJECT="${VAPID_SUBJECT:-mailto:admin@scoutscluj.ro}"

for required_value in \
  AUTH_SESSION_SECRET \
  ORGO_OAUTH_BASE_URL \
  ORGO_OAUTH_CLIENT_ID \
  ORGO_OAUTH_CLIENT_SECRET \
  ORGO_OAUTH_REDIRECT_URI \
  PUBLIC_API_BASE_URL \
  WEB_ORIGIN \
  WEB_ORIGINS; do
  if [[ -z "${!required_value}" ]]; then
    echo "Application secret is missing ${required_value}." >&2
    exit 1
  fi
done

APP_HOST_NAME="$(origin_host "${WEB_ORIGIN}")"

if [[ -z "${APP_HOST_NAME}" ]]; then
  echo "WEB_ORIGIN must contain a hostname." >&2
  exit 1
fi

: >"${API_ENV_FILE}"
write_env_value "${API_ENV_FILE}" NODE_ENV production
write_env_value "${API_ENV_FILE}" PORT 3000
write_env_value "${API_ENV_FILE}" API_PORT 3000
write_env_value "${API_ENV_FILE}" DATABASE_URL "${DATABASE_URL}"
write_env_value "${API_ENV_FILE}" DATABASE_SSL true
write_env_value "${API_ENV_FILE}" DATABASE_SSL_REJECT_UNAUTHORIZED false
write_env_value "${API_ENV_FILE}" AWS_REGION "${AWS_REGION}"
write_env_value "${API_ENV_FILE}" PAYMENT_CONFIG_KMS_KEY_ID "${PAYMENT_CONFIG_KMS_KEY_ID}"
write_env_value "${API_ENV_FILE}" AUTH_SESSION_SECRET "${AUTH_SESSION_SECRET}"
write_env_value "${API_ENV_FILE}" ORGO_OAUTH_BASE_URL "${ORGO_OAUTH_BASE_URL}"
write_env_value "${API_ENV_FILE}" ORGO_OAUTH_CLIENT_ID "${ORGO_OAUTH_CLIENT_ID}"
write_env_value "${API_ENV_FILE}" ORGO_OAUTH_CLIENT_SECRET "${ORGO_OAUTH_CLIENT_SECRET}"
write_env_value "${API_ENV_FILE}" ORGO_OAUTH_REDIRECT_URI "${ORGO_OAUTH_REDIRECT_URI}"
write_env_value "${API_ENV_FILE}" ORGO_API_TOKEN "${ORGO_API_TOKEN}"
write_env_value "${API_ENV_FILE}" ORGO_LOCAL_CENTER_ID "${ORGO_LOCAL_CENTER_ID}"
write_env_value "${API_ENV_FILE}" ORGO_LOCAL_CENTER_NAME "${ORGO_LOCAL_CENTER_NAME:-Centrul Local Cluj}"
write_env_value "${API_ENV_FILE}" ORGO_MEMBER_WRITES_ENABLED "$(secret_value "${APP_SECRET_JSON}" ORGO_MEMBER_WRITES_ENABLED)"
for orgo_key in ORGO_MEMBER_CREATION_ENABLED ORGO_OBJECT_WRITES_ENABLED ORGO_GRADE_FIELD_ID ORGO_EVENT_UNIT_ID ORGO_UNIT_ARCHIVED_STATUS ORGO_UNIT_TYPE_MAP ORGO_ATTENDANCE_STATUS_MAP ORGO_EVENT_STATUS_MAP; do
  write_env_value "${API_ENV_FILE}" "${orgo_key}" "$(secret_value "${APP_SECRET_JSON}" "${orgo_key}")"
done
write_env_value "${API_ENV_FILE}" ORGO_ACTIVE_STATUS "${ORGO_ACTIVE_STATUS:-ACTIVE}"
write_env_value "${API_ENV_FILE}" ORGO_WITHDRAWN_STATUS "$(secret_value "${APP_SECRET_JSON}" ORGO_WITHDRAWN_STATUS)"
write_env_value "${API_ENV_FILE}" PUBLIC_API_BASE_URL "${PUBLIC_API_BASE_URL}"
write_env_value "${API_ENV_FILE}" NETOPIA_IPN_PUBLIC_KEY "${NETOPIA_IPN_PUBLIC_KEY}"
write_env_value "${API_ENV_FILE}" WEB_ORIGIN "${WEB_ORIGIN}"
write_env_value "${API_ENV_FILE}" MCP_ORIGIN "${WEB_ORIGIN%/}"
write_env_value "${API_ENV_FILE}" MCP_ENABLED "${MCP_ENABLED:-false}"
write_env_value "${API_ENV_FILE}" MCP_CLIENTS "${MCP_CLIENTS}"
write_env_value "${API_ENV_FILE}" WEB_ORIGINS "${WEB_ORIGINS}"
write_env_value "${API_ENV_FILE}" ACTIVITY_MAIL_ENDPOINT "$(secret_value "${APP_SECRET_JSON}" ACTIVITY_MAIL_ENDPOINT)"
write_env_value "${API_ENV_FILE}" ACTIVITY_MAIL_TOKEN "$(secret_value "${APP_SECRET_JSON}" ACTIVITY_MAIL_TOKEN)"
write_env_value "${API_ENV_FILE}" MEMBERSHIP_WEB_ORIGIN "${WEB_ORIGIN}"
write_env_value "${API_ENV_FILE}" MEMBERSHIP_API_ORIGIN "${PUBLIC_API_BASE_URL}"
write_env_value "${API_ENV_FILE}" VAPID_PUBLIC_KEY "${VAPID_PUBLIC_KEY}"
write_env_value "${API_ENV_FILE}" VAPID_PRIVATE_KEY "${VAPID_PRIVATE_KEY}"
write_env_value "${API_ENV_FILE}" VAPID_SUBJECT "${VAPID_SUBJECT}"
write_env_value "${API_ENV_FILE}" FINANCE_GMAIL_CLIENT_ID "${FINANCE_GMAIL_CLIENT_ID}"
write_env_value "${API_ENV_FILE}" FINANCE_GMAIL_CLIENT_SECRET "${FINANCE_GMAIL_CLIENT_SECRET}"
write_env_value "${API_ENV_FILE}" FINANCE_GMAIL_REFRESH_TOKEN "${FINANCE_GMAIL_REFRESH_TOKEN}"
write_env_value "${API_ENV_FILE}" FINANCE_GMAIL_SENDER_EMAIL "${FINANCE_GMAIL_SENDER_EMAIL}"
write_env_value "${API_ENV_FILE}" KEEZ_DOCUMENT_EMAIL_EXPECTED_SENDER "${KEEZ_DOCUMENT_EMAIL_EXPECTED_SENDER}"
write_env_value "${API_ENV_FILE}" KEEZ_DOCUMENT_EMAIL_RECIPIENT "${KEEZ_DOCUMENT_EMAIL_RECIPIENT}"
write_env_value "${API_ENV_FILE}" GOOGLE_CALENDAR_API_KEY "$(secret_value "${APP_SECRET_JSON}" GOOGLE_CALENDAR_API_KEY)"
write_env_value "${API_ENV_FILE}" GOOGLE_CALENDAR_EVENTS_ID "$(secret_value "${APP_SECRET_JSON}" GOOGLE_CALENDAR_EVENTS_ID)"
write_env_value "${API_ENV_FILE}" GOOGLE_CALENDAR_HEADQUARTERS_ID "$(secret_value "${APP_SECRET_JSON}" GOOGLE_CALENDAR_HEADQUARTERS_ID)"
write_env_value "${API_ENV_FILE}" GOOGLE_CALENDAR_DAILY_REQUEST_LIMIT "$(secret_value "${APP_SECRET_JSON}" GOOGLE_CALENDAR_DAILY_REQUEST_LIMIT)"

: >"${WEB_ENV_FILE}"
write_env_value "${WEB_ENV_FILE}" NODE_ENV production
write_env_value "${WEB_ENV_FILE}" MCP_ENABLED "${MCP_ENABLED:-false}"
write_env_value "${WEB_ENV_FILE}" BODY_SIZE_LIMIT 16M
write_env_value "${WEB_ENV_FILE}" HOST 0.0.0.0
write_env_value "${WEB_ENV_FILE}" PORT 3000
write_env_value "${WEB_ENV_FILE}" ORIGIN "${WEB_ORIGIN}"
write_env_value "${WEB_ENV_FILE}" PUBLIC_API_BASE_URL "${PUBLIC_API_BASE_URL}"
write_env_value "${WEB_ENV_FILE}" PUBLIC_APP_VERSION "${PUBLIC_APP_VERSION}"
write_env_value "${WEB_ENV_FILE}" PUBLIC_COMMIT_HASH "${PUBLIC_COMMIT_HASH}"

chmod 600 "${API_ENV_FILE}" "${WEB_ENV_FILE}"

REGISTRY="${API_IMAGE%%/*}"
aws ecr get-login-password --region "${AWS_REGION}" |
  docker login --username AWS --password-stdin "${REGISTRY}"

# Retain images referenced by any container, including the running production
# version. Old, unused releases remain available in ECR for rollback.
# Do this before pulling: accumulated releases can otherwise fill the disk.
docker image prune --all --force

docker pull "${API_IMAGE}"
docker pull "${WEB_IMAGE}"

echo "Running database migrations with ${API_IMAGE}"
docker run --rm \
  --name scoutscluj-api-migrate \
  --log-driver awslogs \
  --log-opt "awslogs-region=${AWS_REGION}" \
  --log-opt "awslogs-group=${API_LOG_GROUP}" \
  --log-opt awslogs-stream=scoutscluj-api-migrate \
  --log-opt mode=non-blocking \
  --log-opt max-buffer-size=4m \
  --env-file "${API_ENV_FILE}" \
  "${API_IMAGE}" \
  node apps/api/dist/migrate.js

echo "Importing kitchen legacy catalog with ${API_IMAGE}"
docker run --rm \
  --name scoutscluj-api-kitchen-seed \
  --log-driver awslogs \
  --log-opt "awslogs-region=${AWS_REGION}" \
  --log-opt "awslogs-group=${API_LOG_GROUP}" \
  --log-opt awslogs-stream=scoutscluj-api-kitchen-seed \
  --log-opt mode=non-blocking \
  --log-opt max-buffer-size=4m \
  --env-file "${API_ENV_FILE}" \
  "${API_IMAGE}" \
  node apps/api/dist/seed-kitchen-catalog.js

restart_caddy "${APP_HOST_NAME}"

docker rm -f scoutscluj-api scoutscluj-web >/dev/null 2>&1 || true

docker run -d \
  --name scoutscluj-api \
  --restart unless-stopped \
  --log-driver awslogs \
  --log-opt "awslogs-region=${AWS_REGION}" \
  --log-opt "awslogs-group=${API_LOG_GROUP}" \
  --log-opt awslogs-stream=scoutscluj-api \
  --log-opt mode=non-blocking \
  --log-opt max-buffer-size=4m \
  --env-file "${API_ENV_FILE}" \
  -p 127.0.0.1:3000:3000 \
  "${API_IMAGE}"

docker run -d \
  --name scoutscluj-web \
  --restart unless-stopped \
  --log-driver awslogs \
  --log-opt "awslogs-region=${AWS_REGION}" \
  --log-opt "awslogs-group=${WEB_LOG_GROUP}" \
  --log-opt awslogs-stream=scoutscluj-web \
  --log-opt mode=non-blocking \
  --log-opt max-buffer-size=4m \
  --env-file "${WEB_ENV_FILE}" \
  -p 127.0.0.1:3001:3000 \
  "${WEB_IMAGE}"

for attempt in {1..30}; do
  if curl -fsS http://127.0.0.1:3000/api/health >/dev/null &&
    curl -fsS http://127.0.0.1:3001/health >/dev/null; then
    echo "Deployment health checks passed."
    docker image prune -af --filter "until=168h" >/dev/null || true
    exit 0
  fi

  sleep 2
done

echo "Deployment health checks failed." >&2
print_container_logs scoutscluj-api "${API_LOG_GROUP}"
print_container_logs scoutscluj-web "${WEB_LOG_GROUP}"
print_container_logs scoutscluj-caddy "${CADDY_LOG_GROUP}"
exit 1
