#!/usr/bin/env bash
set -euo pipefail

api_only=false
ui_only=false
if [[ ${1:-} == --api-only ]]; then api_only=true; shift; fi
if [[ ${1:-} == --ui-only ]]; then ui_only=true; shift; fi
if [[ $# != 0 || ( "$api_only" == true && "$ui_only" == true ) ]]; then echo 'Usage: scripts/deploy.sh [--api-only|--ui-only]' >&2; exit 2; fi

repo_root="$(git rev-parse --show-toplevel)"
revision="$(git -C "$repo_root" rev-parse HEAD)"
config="${HANASAND_MAIL_NGINX_CONFIG:-/home/hanasand/openresty/nginx/conf.d/default.conf}"
production_env="${HANASAND_MAIL_API_ENV_FILE:-/home/hanasand/hanasand/.env}"
container="hanasand_mail_ui"
candidate="hanasand_mail_ui_candidate"
container_previous="${container}_previous"
ui_previous_stopped=false
ui_previous_renamed=false
image="hanasand-mail-ui:${revision}"
api_image="hanasand-mail-api:${revision}"
api_compose="$repo_root/api/compose.example.yml"
api_project=""
api_port=""
backup=""
config_changed=false
finished=false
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

bash "$repo_root/api/scripts/test-staging.sh"

if [[ "$api_only" != true ]]; then
    docker build --pull --build-arg NEXT_PUBLIC_MAIL_API_BASE=https://mail.hanasand.com/api -t "$image" "$repo_root"
    docker rm -f "$candidate" >/dev/null 2>&1 || true
    docker run -d --name "$candidate" --restart unless-stopped --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 512m --cpus 1 -p 127.0.0.1:3121:3000 "$image" >/dev/null
fi
cleanup() {
    status=$?
    if [[ "$config_changed" == true && -n "$backup" && -f "$backup" ]]; then
        cp -p "$backup" "$config"
        docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null 2>&1 || true
        docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null 2>&1 || true
    fi
    if [[ "$api_only" != true ]]; then
        docker rm -f "$candidate" "${container}_next" >/dev/null 2>&1 || true
        if [[ "$finished" != true && "$ui_previous_renamed" == true ]]; then
            docker rm -f "$container" >/dev/null 2>&1 || true
            docker rename "$container_previous" "$container" >/dev/null 2>&1 || true
            docker start "$container" >/dev/null 2>&1 || true
        elif [[ "$finished" != true && "$ui_previous_stopped" == true ]]; then
            docker start "$container" >/dev/null 2>&1 || true
        fi
    fi
    if [[ "$finished" != true && -n "$api_project" ]]; then compose_api down >/dev/null 2>&1 || true; fi
    if [[ "$api_only" != true || "$finished" != true ]]; then [[ -z "$backup" ]] || rm -f "$backup"; fi
    exit "$status"
}
trap cleanup EXIT
if [[ "$api_only" != true ]]; then
    for attempt in $(seq 1 40); do
        if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:3121/health | grep -q '"service":"hanasand-mail"'; then break; fi
        if [[ "$attempt" == 40 ]]; then docker logs "$candidate" >&2; exit 1; fi
        sleep 2
    done
fi

# Build and verify the candidate before waiting on the shared deploy lock.
# Only the production switch needs to serialize with the main-site proxy reload.
exec 9>/tmp/hanasand-full-deploy.lock
flock -x 9

read -r active_port active_api_port < <(python3 - "$config" <<'PYPORT'
from pathlib import Path
import re, sys
text = Path(sys.argv[1]).read_text()
matches = []
for start in re.finditer(r'(?m)^server\s*\{', text):
    depth = 0
    for index in range(start.end() - 1, len(text)):
        depth += text[index] == '{'
        depth -= text[index] == '}'
        if depth == 0:
            block = text[start.start():index + 1]
            if re.search(r'(?m)^\s*server_name\s+mail\.hanasand\.com\s*;', block): matches.append(block)
            break
if len(matches) != 1: raise SystemExit('Expected exactly one mail.hanasand.com OpenResty server block.')
web = re.search(r'(?m)^\s*location\s+/\s*\{[^}]*?proxy_pass\s+http://127\.0\.0\.1:(\d+)\s*;', matches[0])
api = re.search(r'(?m)^\s*location\s+\^~\s+/api/mail/\s*\{[^}]*?proxy_pass\s+http://127\.0\.0\.1:(\d+)\s*;', matches[0])
print(web.group(1) if web else '0', api.group(1) if api else '0')
PYPORT
)
if [[ "$api_only" == true && "$active_api_port" != 3101 && "$active_api_port" != 3103 ]]; then
    echo 'API-only deployment requires an existing Mail API upstream.' >&2
    exit 1
fi
# OpenResty's tracked mail.hanasand.com route points to port 3100. Keep the
# standalone UI on that canonical port so OpenResty redeploys cannot restore a
# route to an inactive alternate port.
port=3100
if [[ "$active_api_port" == 3101 || "$active_api_port" == 10001 || "$active_api_port" == 10085 || "$active_api_port" == 8085 ]]; then api_port=3103; else api_port=3101; fi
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
if ! curl --fail --silent --show-error --max-time 5 http://127.0.0.1:13101/ready | grep -q '"service":"identity"'; then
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

    if docker ps -a --format '{{.Names}}' | grep -Fxq "$container_previous"; then
        echo "A prior rollback container already exists: $container_previous" >&2
        exit 1
    fi
    docker stop "$container" >/dev/null
    ui_previous_stopped=true
    docker rename "$container" "$container_previous"
    ui_previous_renamed=true
    docker rm -f "$candidate" >/dev/null
    docker rm -f "${container}_next" >/dev/null 2>&1 || true
    docker run -d --name "${container}_next" --restart unless-stopped --read-only --tmpfs /tmp:rw,noexec,nosuid,size=32m --memory 512m --cpus 1 -p "127.0.0.1:${port}:3000" "$image" >/dev/null
    for attempt in $(seq 1 40); do
        if curl --fail --silent --show-error --max-time 3 http://127.0.0.1:"$port"/health | grep -q '"service":"hanasand-mail"'; then break; fi
        if [[ "$attempt" == 40 ]]; then docker logs "${container}_next" >&2; docker rm -f "${container}_next" >/dev/null; exit 1; fi
        sleep 2
    done
fi

backup="$(mktemp "${config}.mail-backup.XXXXXX")"
cp -p "$config" "$backup"
config_changed=true
python3 - "$config" "$port" "$api_port" "$api_only" "$active_api_port" "$ui_only" <<'PY'
from pathlib import Path
import re, sys
path, port, api_port = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
api_only = sys.argv[4] == 'true'
ui_only = sys.argv[6] == 'true'
text = path.read_text()
matches = []
for start in re.finditer(r'(?m)^server\s*\{', text):
    depth = 0
    for index in range(start.end() - 1, len(text)):
        depth += text[index] == '{'
        depth -= text[index] == '}'
        if depth == 0:
            block = text[start.start():index + 1]
            if re.search(r'(?m)^\s*server_name\s+mail\.hanasand\.com\s*;', block): matches.append((start.start(), index + 1, block))
            break
if len(matches) != 1: raise SystemExit('Expected exactly one mail.hanasand.com server block.')
start, end, block = matches[0]
if ui_only:
    root = re.compile(r'(?ms)^\s*location\s+/\s*\{.*?^\s*\}')
    def update_root(match):
        updated, count = re.subn(r'(?m)(^\s*proxy_pass\s+http://127\.0\.0\.1:)\d+(\s*;)', rf'\g<1>{port}\g<2>', match.group(0))
        if count != 1: raise SystemExit('Expected one web upstream in the Mail root route.')
        return updated
    updated, count = root.subn(update_root, block)
    if count != 1: raise SystemExit('Expected exactly one root location in the mail server block.')
    path.write_text(text[:start] + updated + text[end:])
    raise SystemExit(0)
if api_only:
    for route in (r'/api/mail/',):
        pattern = rf'(?m)(^\s*location\s+\^~\s+{re.escape(route)}\s*\{{[^}}]*?proxy_pass\s+http://127\.0\.0\.1:){re.escape(sys.argv[5])}(\s*;)'
        block, count = re.subn(pattern, lambda match: match.group(1) + api_port + match.group(2), block)
        if count != 1: raise SystemExit('Expected exactly one existing Mail API upstream.')
    for route in (r'/api/auth/', r'/api/auth/sso/start'):
        block, _ = re.subn(rf'(?ms)^[ \t]*location\s+(?:\^~\s+)?{re.escape(route)}\s*\{{.*?^[ \t]*\}}(?:\n|$)', '', block)
    path.write_text(text[:start] + block + text[end:])
    raise SystemExit(0)
for route in (r'/api/auth/', r'/api/mail/', r'/api/backend/mail/'):
    block, _ = re.subn(rf'(?ms)^[ \t]*location\s+\^~\s+{re.escape(route)}\s*\{{.*?^[ \t]*\}}(?:\n|$)', '', block)
for route in (r'/api/auth/sessions', r'/api/auth/sso/start'):
    block, _ = re.subn(rf'(?ms)^[ \t]*location\s*=\s*{re.escape(route)}\s*\{{.*?^[ \t]*\}}(?:\n|$)', '', block)
root = re.compile(r'(?ms)^\s*location\s+/\s*\{.*?^\s*\}')
replacement = f'''    location = /api/auth/sessions {{
        proxy_pass http://hanasand_auth;
        include snippets/proxy-headers.conf;
    }}

    location ^~ /api/mail/ {{
        client_max_body_size 25m;
        proxy_request_buffering off;
        proxy_pass http://127.0.0.1:{api_port};
        include snippets/proxy-headers.conf;
    }}

    location / {{
        log_by_lua_file /usr/local/openresty/nginx/lua/traffic_logger.lua;
        proxy_pass http://127.0.0.1:{port};
        include snippets/proxy-headers.conf;
    }}'''
updated, count = root.subn(replacement, block)
if count != 1: raise SystemExit('Expected exactly one root location in the mail server block.')
path.write_text(text[:start] + updated + text[end:])
PY
if ! docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null; then
    echo 'OpenResty rejected the mail route configuration; rolling back.' >&2
    exit 1
fi
docker exec openresty /usr/local/openresty/bin/openresty -s reload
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
if [[ "$ui_only" == true ]]; then
    route_label='Mail web'
else
    route_label='Mail API'
fi
if [[ "$ui_only" == true ]]; then
    route_loaded=false
    if python3 - "$config" "$port" <<'PYROUTE'
from pathlib import Path
import re, sys
text = Path(sys.argv[1]).read_text()
matches = []
for start in re.finditer(r'(?m)^server\s*\{', text):
    depth = 0
    for index in range(start.end() - 1, len(text)):
        depth += text[index] == '{'
        depth -= text[index] == '}'
        if depth == 0:
            block = text[start.start():index + 1]
            if re.search(r'(?m)^\s*server_name\s+mail\.hanasand\.com\s*;', block): matches.append(block)
            break
if len(matches) != 1: raise SystemExit(1)
root = re.search(r'(?ms)^\s*location\s+/\s*\{.*?^\s*\}', matches[0])
if not root or not re.search(rf'(?m)^\s*proxy_pass\s+http://127\.0\.0\.1:{re.escape(sys.argv[2])}\s*;', root.group(0)): raise SystemExit(1)
PYROUTE
    then route_loaded=true; fi
else
    route_loaded=false
    if docker exec openresty /usr/local/openresty/bin/openresty -T 2>&1 \
        | grep -F "proxy_pass http://127.0.0.1:${api_port};" >/dev/null; then route_loaded=true; fi
fi
if [[ "$route_loaded" != true ]]; then
    echo "OpenResty did not load the candidate ${route_label} route; rolling back." >&2
    cp -p "$backup" "$config"
    docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null
    docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null
    if [[ "$api_only" != true ]]; then docker rm -f "${container}_next" >/dev/null 2>&1 || true; fi
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
mail_route_ready=false
for attempt in $(seq 1 20); do
    if curl_local_mail --fail --silent --max-time 5 https://mail.hanasand.com:8443/health | grep -q '"service":"hanasand-mail"'; then
        mail_route_ready=true
        break
    fi
    sleep 1
done
if [[ "$mail_route_ready" != true ]]; then
    cp -p "$backup" "$config"
    docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null
    docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null
    if [[ "$api_only" != true ]]; then docker rm -f "${container}_next" >/dev/null 2>&1 || true; fi
    exit 1
fi
if [[ "$ui_only" != true ]] && ! wait_for_mail_status 401 https://mail.hanasand.com:8443/api/mail/overview; then
    api_status="$(curl_local_mail --silent --show-error --max-time 5 --output /dev/null --write-out '%{http_code}' https://mail.hanasand.com:8443/api/mail/overview || true)"
    api_response_headers="$(curl_local_mail --silent --show-error --max-time 5 --dump-header - --output /dev/null https://mail.hanasand.com:8443/api/mail/overview || true)"
    echo "Dedicated Mail API route returned HTTP ${api_status:-no response}; response headers follow; rolling back." >&2
    tr -d '\r' <<<"$api_response_headers" | grep -iE '^(HTTP/|server:|content-type:|x-powered-by:|via:)' >&2 || true
    cp -p "$backup" "$config"
    docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null
    docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null
    if [[ "$api_only" != true ]]; then docker rm -f "${container}_next" >/dev/null 2>&1 || true; fi
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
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
if [[ "$mail_root_redirect" != 307\ https://identity.hanasand.com/login\?* ]] \
    || [[ "$mail_root_redirect" != *'returnTo=https%3A%2F%2Fmail.hanasand.com%2F'* ]] \
    || [[ "$mail_root_redirect" != *'expired=true'* ]]; then
    echo "Standalone Mail did not redirect expired sessions to Identity with a Mail return URL (got ${mail_root_redirect:-no response}); rolling back." >&2
    cp -p "$backup" "$config"
    docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null
    docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null
    if [[ "$api_only" != true ]]; then docker rm -f "${container}_next" >/dev/null 2>&1 || true; fi
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
identity_url=https://mail.hanasand.com:8443/api/auth/sessions
if [[ "$ui_only" != true ]] && ! wait_for_mail_status 401 "$identity_url"; then
    identity_status="$(curl_local_mail --silent --show-error --max-time 5 --output /dev/null --write-out '%{http_code}' "$identity_url" || true)"
    echo "Mail host Identity route returned HTTP ${identity_status:-no response}, expected 401 for an unauthenticated role lookup; rolling back." >&2
    cp -p "$backup" "$config"
    docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null
    docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null
    if [[ "$api_only" != true ]]; then docker rm -f "${container}_next" >/dev/null 2>&1 || true; fi
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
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
if [[ "$ui_only" != true && "$cors_allowed" != true ]]; then
    echo 'Mail API CORS did not allow the Hanasand dashboard; rolling back.' >&2
    cp -p "$backup" "$config"
    docker exec openresty /usr/local/openresty/bin/openresty -t >/dev/null
    docker exec openresty /usr/local/openresty/bin/openresty -s reload >/dev/null
    if [[ "$api_only" != true ]]; then docker rm -f "${container}_next" >/dev/null 2>&1 || true; fi
    compose_api down >/dev/null 2>&1 || true
    exit 1
fi
if [[ "$api_only" != true ]]; then
    docker rename "${container}_next" "$container"
    docker rm -f "$container_previous" >/dev/null
    if [[ "$active_api_port" != 0 && "$ui_only" != true ]]; then
        old_slot=$active_api_port
        case "$old_slot" in
            3101|10001|10085) old_slot=8085 ;;
            3103|10003|10086) old_slot=8086 ;;
        esac
        old_api_project="hanasand-mail-api-${old_slot}"
        sleep 5
        old_api_ipv4_address="$(awk -F= -v key="MAIL_API_IPV4_ADDRESS_${old_slot}" '$1 == key { sub(/^[^=]*=/, ""); print; exit }' "$production_env")"
        compose_api_for "$active_api_port" "$old_api_ipv4_address" "$old_api_project" down >/dev/null 2>&1 || true
    fi
fi
finished=true
config_changed=false
if [[ "$api_only" == true ]]; then
    printf 'Deployed %s: dedicated Mail API is live; UI unchanged, previous API retained on port %s; rollback config %s.\n' "$revision" "$active_api_port" "$backup"
elif [[ "$ui_only" == true ]]; then
    printf 'Deployed %s: standalone mail UI is live; API routes unchanged; rollback config %s.\n' "$revision" "$backup"
else
    printf 'Deployed %s: standalone mail UI and dedicated Mail API are live on mail.hanasand.com.\n' "$revision"
fi
