#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
project="hanasand-mail-api-staging"
compose=(docker compose --project-name "$project" -f "$root/compose.staging.yml")
cleanup() { "${compose[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

# Some production hosts exhaust Docker's automatic address pools. Select a
# small private subnet that does not overlap an existing Docker network or
# host route so the isolated staging network remains portable across hosts.
if [[ -z "${MAIL_API_STAGING_SUBNET:-}" ]]; then
    export MAIL_API_STAGING_SUBNET="$(python3 - <<'PY'
import ipaddress
import json
import subprocess

network_ids = subprocess.check_output(["docker", "network", "ls", "-q"], text=True).split()
occupied = []
if network_ids:
    details = json.loads(subprocess.check_output(["docker", "network", "inspect", *network_ids], text=True))
    for network in details:
        for config in (network.get("IPAM") or {}).get("Config") or []:
            subnet = config.get("Subnet")
            if subnet and ":" not in subnet:
                occupied.append(ipaddress.ip_network(subnet, strict=False))

routes = subprocess.check_output(["ip", "-o", "-4", "route", "show", "table", "all"], text=True)
for line in routes.splitlines():
    destination = line.split()[0]
    if destination == "default" or "/" not in destination:
        continue
    try:
        occupied.append(ipaddress.ip_network(destination, strict=False))
    except ValueError:
        pass

for third_octet in range(255, -1, -1):
    candidate = ipaddress.ip_network(f"10.251.{third_octet}.0/24")
    if not any(candidate.overlaps(network) for network in occupied):
        print(candidate)
        break
else:
    raise SystemExit("No free 10.251.0.0/16 subnet is available for isolated staging.")
PY
)"
fi

"${compose[@]}" up -d --build --wait
docker compose --project-name "$project" -f "$root/compose.staging.yml" exec -T mail-api bun -e '
const health = await fetch("http://127.0.0.1:8081/health")
const healthBody = await health.json()
if (!health.ok || healthBody.service !== "mail-api") throw new Error("Mail API health failed")

const unauthorized = await fetch("http://127.0.0.1:8081/api/mail/overview")
if (unauthorized.status !== 401) throw new Error(`Unauthenticated overview returned ${unauthorized.status}, expected 401`)

const preflight = await fetch("http://127.0.0.1:8081/api/mail/overview", {
  method: "OPTIONS",
  headers: {
    Origin: "https://hanasand.com",
    "Access-Control-Request-Method": "GET",
    "Access-Control-Request-Headers": "authorization,content-type,id,dpop",
  },
})
if (preflight.headers.get("access-control-allow-origin") !== "https://hanasand.com") throw new Error("Dashboard origin is not allowed by CORS")
if (!preflight.headers.get("access-control-allow-headers")?.toLowerCase().includes("authorization")) throw new Error("Authorization is not allowed by CORS")
console.log("Staging passed: database-backed health, unauthorized request rejection, and dashboard CORS.")
'
