#!/usr/bin/env bash
set -euo pipefail

phase=both
case ${1:-} in
    --prepare|--activate) phase=${1#--}; shift ;;
esac
api_only=false
ui_only=false
if [[ ${1:-} == --api-only ]]; then api_only=true; shift; fi
if [[ ${1:-} == --ui-only ]]; then ui_only=true; shift; fi
if [[ $# != 0 || ( "$api_only" == true && "$ui_only" == true ) ]]; then echo 'Usage: scripts/deploy.sh [--prepare|--activate] [--api-only|--ui-only]' >&2; exit 2; fi

repo_root="$(git rev-parse --show-toplevel)"
revision="$(git -C "$repo_root" rev-parse HEAD)"
config="${HANASAND_MAIL_NGINX_CONFIG:-/home/hanasand/openresty/nginx/conf.d/default.conf}"
production_env="${HANASAND_MAIL_API_ENV_FILE:-/home/hanasand/hanasand/.env}"
image="hanasand-mail-ui:${revision}"
api_image="hanasand-mail-api:${revision}"
api_compose="$repo_root/api/compose.example.yml"
if [[ ! -f "$config" ]]; then
    echo "OpenResty config not found: $config" >&2
    exit 1
fi
if ! docker inspect openresty >/dev/null 2>&1; then
    echo 'OpenResty container not found.' >&2
    exit 1
fi
live_config_dir="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/usr/local/openresty/nginx/conf.d"}}{{.Source}}{{end}}{{end}}' openresty)"
if [[ -z "$live_config_dir" || "$(realpath -m "$config")" != "$(realpath -m "$live_config_dir/default.conf")" ]]; then
    echo "Mail deployment config must be OpenResty's mounted live config ($live_config_dir/default.conf)." >&2
    exit 1
fi
if [[ "$(git -C "$repo_root" branch --show-current)" != main ]]; then
    echo 'Deploy the mail app from main.' >&2
    exit 1
fi
if [[ -n "$(git -C "$repo_root" status --porcelain)" ]]; then
    echo 'The mail app checkout must be clean before deployment.' >&2
    exit 1
fi
if [[ "$ui_only" != true && ( ! -f "$production_env" || ! -f "$api_compose" ) ]]; then
    echo 'Mail API production configuration is missing.' >&2
    exit 1
fi
if [[ "$ui_only" != true ]]; then
    browser_reputation_token="$(awk -F= '$1 == "BROWSER_REPUTATION_LOOKUP_TOKEN" { sub(/^[^=]*=/, ""); print; exit }' "$production_env")"
    if [[ ! "$browser_reputation_token" =~ ^[a-f0-9]{64}$ ]]; then
        echo 'Set BROWSER_REPUTATION_LOOKUP_TOKEN to the matching Browser service secret in the Mail API environment.' >&2
        exit 1
    fi
fi


exec 8>"$(git rev-parse --git-path mail-deploy.lock)"
flock -x 8
dir="$(dirname "$config")"
ui_flag="$dir/.mail-ui-alt"
api_flag="$dir/.mail-api-alt"
state="$(git rev-parse --git-path mail-prepared)"
active_port=3100
port=3121
candidate=hanasand_mail_ui_alt
active_api_port=3101
api_port=3103
if [[ -f "$ui_flag" ]]; then active_port=3121; port=3100; candidate=hanasand_mail_ui; fi
if [[ -f "$api_flag" ]]; then active_api_port=3103; api_port=3101; fi

check_slot() {
    curl --max-time 3 -sS --haproxy-protocol --resolve mail.hanasand.com:8443:127.0.0.1 \
        -D - -o /dev/null "https://mail.hanasand.com:8443/$1" | tr -d '\r' | grep -Fix "X-Mail-Slot: $2" >/dev/null
}
check_slot health "$active_port"
check_slot api/mail/overview "$active_api_port"

if [[ "$ui_only" != true ]]; then
    # Preserve the existing Docker network slots and Compose project identities.
    if [[ "$api_port" == 3101 ]]; then api_slot=8085; else api_slot=8086; fi
    api_ipv4_address="$(awk -F= -v key="MAIL_API_IPV4_ADDRESS_${api_slot}" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$production_env")"
    if [[ ! "$api_ipv4_address" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]; then
        echo "Set MAIL_API_IPV4_ADDRESS_${api_slot} to an unused address on the mail Docker network." >&2
        exit 1
    fi
    api_project="hanasand-mail-api-${api_slot}"
fi
compose_api_for() {
    local port="$1" address="$2" project="$3"
    shift 3
    MAIL_API_IMAGE="$api_image" MAIL_API_PORT="$port" MAIL_API_IPV4_ADDRESS="$address" \
        docker compose --project-name "$project" --env-file "$production_env" -f "$api_compose" "$@"
}
compose_api() {
    compose_api_for "$api_port" "$api_ipv4_address" "$api_project" "$@"
}


candidate_ids() {
    if [[ "$api_only" != true ]]; then docker inspect -f '{{.Id}}' "$candidate" || return 1; fi
    if [[ "$ui_only" != true ]]; then docker inspect -f '{{.Id}}' "$api_project-mail-api-1" || return 1; fi
}
key="$revision $api_only $ui_only $port $api_port"
if [[ "$phase" != activate ]]; then
    : > "$state"
bash "$repo_root/api/scripts/test-staging.sh"

if [[ "$api_only" != true ]]; then
    docker build --pull --build-arg NEXT_PUBLIC_MAIL_API_BASE=https://mail.hanasand.com/api -t "$image" "$repo_root"
    docker rm -f "$candidate" >/dev/null 2>&1 || true
    docker run -d --name "$candidate" --restart unless-stopped --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 512m --cpus 1 -p 127.0.0.1:$port:3000 "$image" >/dev/null
fi
if [[ "$api_only" != true ]]; then
    for attempt in $(seq 1 40); do
        if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:$port/health | grep -q '"service":"hanasand-mail"'; then break; fi
        if [[ "$attempt" == 40 ]]; then docker logs "$candidate" >&2; exit 1; fi
        sleep 0.2
    done
fi
if [[ "$ui_only" != true ]]; then
compose_api build
compose_api up -d --no-build --wait
api_container="$(compose_api ps -q mail-api)"
if [[ -z "$api_container" || "$(docker inspect -f '{{.State.Health.Status}}' "$api_container")" != healthy ]]; then
    echo 'Mail API candidate did not become healthy.' >&2
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
if ! docker exec "$api_container" bun -e '
const endpoint = process.env.BROWSER_REPUTATION_LOOKUP_URL
const token = process.env.BROWSER_REPUTATION_LOOKUP_TOKEN
if (!endpoint || !token) throw new Error("Managed Browser lookup is not configured")
const response = await fetch(endpoint, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ kind: "invalid", value: "" }),
  signal: AbortSignal.timeout(5000),
})
if (response.status !== 400) throw new Error(`Browser reputation route returned HTTP ${response.status}, expected 400 for invalid input`)
console.log("Private Browser reputation route is reachable and authenticated.")
'; then
    echo 'Mail API candidate could not authenticate to the private Browser reputation route.' >&2
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
candidate_api_status="$(curl --silent --show-error --max-time 5 --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:${api_port}/api/mail/overview" || true)"
if [[ "$candidate_api_status" != 401 ]]; then
    echo "Mail API candidate returned HTTP ${candidate_api_status:-no response}, expected 401." >&2
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
identity_probe_status="$(curl --silent --show-error --max-time 8 --output /dev/null --write-out '%{http_code}' \
    -H 'id: mail-deployment-probe' \
    -H 'Authorization: Bearer invalid-mail-deployment-probe' \
    "http://127.0.0.1:${api_port}/api/mail/overview" || true)"
if [[ "$identity_probe_status" != 401 ]]; then
    echo "Mail API could not validate a session with Identity (HTTP ${identity_probe_status:-no response})." >&2
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
if ! docker exec "$api_container" bun -e '
const base = process.env.MAIL_INTERNAL_URL || "http://127.0.0.1:8081"
const response = await fetch(new URL("/jmap/session", base), { signal: AbortSignal.timeout(5000) })
if (!response.ok) throw new Error(`Stalwart returned HTTP ${response.status}`)
const session = await response.json()
if (typeof session.apiUrl !== "string" || !session.apiUrl) throw new Error("Stalwart returned no JMAP API URL")
console.log("Stalwart JMAP endpoint is reachable.")
'; then
    echo 'Mail API could not reach Stalwart JMAP.' >&2
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
if ! curl --fail --silent --show-error --max-time 5 http://127.0.0.1:3701/ready | grep -q '"service":"identity"'; then
    echo 'Production Identity is not ready to validate mail sessions.' >&2
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
fi
if [[ "$api_only" != true ]]; then
    if [[ "$ui_only" != true ]]; then
    if ! docker exec "$api_container" bun run provision:shared-mailboxes; then
        echo 'Shared Mailboxes could not be provisioned and verified; keeping the current Mail API active.' >&2
        compose_api down >/dev/null 2>&1 || true
        exit 1
    fi
    fi

fi
ids="$(candidate_ids)"
printf '%s\n%s\n' "$key" "$ids" > "$state"
if [[ "$phase" == prepare ]]; then echo "Prepared $revision"; exit 0; fi
fi

exec 9>/tmp/hanasand-full-deploy.lock
flock -x 9
ids="$(candidate_ids)"
[[ -s "$state" && "$(cat "$state")" == "$key"$'\n'"$ids" && "$(git rev-parse HEAD)" == "$revision" ]] || {
    echo "Prepare this exact revision and mode before activation." >&2; exit 1
}
check_slot health "$active_port"
check_slot api/mail/overview "$active_api_port"
if [[ "$api_only" != true ]]; then
    curl -fsS --max-time 3 "http://127.0.0.1:$port/health" | grep -q '"service":"hanasand-mail"'
else port=$active_port; fi
if [[ "$ui_only" != true ]]; then
    [[ "$(docker inspect -f '{{.State.Health.Status}}' "$api_project-mail-api-1")" == healthy ]]
    curl -fsS --max-time 3 "http://127.0.0.1:$api_port/health" >/dev/null
else api_port=$active_api_port; fi

set_slots() {
    if [[ "$1" == 3103 ]]; then touch "$api_flag"; else rm -f "$api_flag"; fi
    if [[ "$2" == 3121 ]]; then touch "$ui_flag"; else rm -f "$ui_flag"; fi
}
trap 'set_slots "$active_api_port" "$active_port"' EXIT
trap 'exit 1' INT TERM
set_slots "$api_port" "$port"
check_slot health "$port"
check_slot api/mail/overview "$api_port"
curl_local_mail() {
    curl --haproxy-protocol --resolve mail.hanasand.com:8443:127.0.0.1 "$@"
}
wait_for_mail_status() {
    local expected="$1" url="$2" status
    for attempt in $(seq 1 20); do
        status="$(curl_local_mail --silent --show-error --max-time 5 --output /dev/null --write-out '%{http_code}' "$url" || true)"
        if [[ "$status" == "$expected" ]]; then return 0; fi
        sleep 1
    done
    return 1
}

curl_local_mail -fsS --max-time 3 https://mail.hanasand.com:8443/health | grep -q '"service":"hanasand-mail"'
wait_for_mail_status 401 https://mail.hanasand.com:8443/api/mail/overview
wait_for_mail_status 401 https://mail.hanasand.com:8443/api/auth/sessions
mail_root_redirect=""
for attempt in $(seq 1 20); do
    mail_root_redirect="$(curl_local_mail --silent --show-error --max-time 5 --output /dev/null --write-out '%{http_code} %{redirect_url}' \
        'https://mail.hanasand.com:8443/?expired=true' || true)"
    if [[ "$mail_root_redirect" == 307\ https://identity.hanasand.com/login\?* ]] \
        && [[ "$mail_root_redirect" == *'returnTo=https%3A%2F%2Fmail.hanasand.com%2F'* ]] \
        && [[ "$mail_root_redirect" == *'expired=true'* ]]; then
        break
    fi
    sleep 1
done

[[ "$mail_root_redirect" == 307\ https://identity.hanasand.com/login\?* && "$mail_root_redirect" == *'returnTo=https%3A%2F%2Fmail.hanasand.com%2F'* && "$mail_root_redirect" == *'expired=true'* ]]
cors_allowed=false
for attempt in $(seq 1 20); do
    cors_headers="$(curl_local_mail --silent --show-error --max-time 5 --dump-header - --output /dev/null --request OPTIONS \
        -H 'Origin: https://hanasand.com' \
        -H 'Access-Control-Request-Method: GET' \
        -H 'Access-Control-Request-Headers: authorization,content-type,dpop,id' \
        https://mail.hanasand.com:8443/api/mail/overview || true)"
    if tr -d '\r' <<<"$cors_headers" | grep -qi '^access-control-allow-origin: https://hanasand.com$'; then
        cors_allowed=true
        break
    fi
    sleep 1
done

[[ "$cors_allowed" == true ]]
trap - EXIT INT TERM
echo "Deployed $revision (UI $port, API $api_port)"
