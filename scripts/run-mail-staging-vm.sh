#!/usr/bin/env bash
set -euo pipefail

repo=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
identity_repo=${MAIL_STAGING_IDENTITY_REPO:-/home/ubuntu/hanasand}
api_container=${MAIL_STAGING_API_CONTAINER:-hanasand-api}
identity_container=${MAIL_STAGING_IDENTITY_CONTAINER:-hanasand-auth}
vm=mail-staging
test "$(git -C "$repo" branch --show-current)" = main || { echo 'Mail staging requires main.' >&2; exit 1; }
test -z "$(git -C "$repo" status --porcelain)" || { echo 'Mail staging requires a clean checkout.' >&2; exit 1; }
test -d "$identity_repo/.git" || { echo 'Identity Git checkout is unavailable.' >&2; exit 1; }

# The VM must be an actual organization VM in the product, not an unrelated
# LXD instance with a coincidentally matching name.
docker exec "$api_container" bun -e '
    import run from "./src/utils/db.ts"
    const rows = (await run("SELECT v.name FROM vms v JOIN organizations o ON o.id = v.organization_id WHERE v.name = $1 AND v.deleted_at IS NULL AND o.name = $2 AND o.status = $3", ["mail-staging", "Hanasand", "active"])).rows
    if (rows.length !== 1) throw new Error("mail-staging is not an active Hanasand organization VM")
' >/dev/null
test "$(lxc list "$vm" --format json | python3 -c 'import json,sys; x=json.load(sys.stdin); print(x[0]["type"] if len(x)==1 else "missing")')" = virtual-machine || { echo 'mail-staging virtual machine is missing.' >&2; exit 1; }

identity_image=$(docker inspect -f '{{.Image}}' "$identity_container")
identity_revision=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$identity_image")
git -C "$identity_repo" cat-file -e "$identity_revision^{commit}"
mail_revision=$(git -C "$repo" rev-parse HEAD)

exec 8>/tmp/hanasand-mail-staging-vm.lock
flock -x 8
started=0
guest_root=
host_root=$(mktemp -d /tmp/hanasand-mail-stage.XXXXXX)
cleanup() {
    result=$?
    trap - EXIT
    if test -n "$guest_root"; then lxc exec "$vm" -- rm -rf -- "$guest_root" >/dev/null 2>&1 || result=1; fi
    if test "$started" = 1; then lxc stop "$vm" --timeout 120 >/dev/null 2>&1 || result=1; fi
    rm -rf -- "$host_root"
    exit "$result"
}
trap cleanup EXIT

status=$(lxc list "$vm" --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)[0]["status"])')
if test "$status" = Stopped; then
    lxc start "$vm"
    started=1
elif test "$status" != Running; then
    echo "mail-staging is in unexpected state: $status" >&2
    exit 1
fi
for attempt in $(seq 1 90); do
    if lxc exec "$vm" -- true >/dev/null 2>&1; then break; fi
    if test "$attempt" = 90; then echo 'mail-staging did not become ready.' >&2; exit 1; fi
    sleep 2
done
lxc exec "$vm" -- bash -lc 'timeout 600 cloud-init status --wait >/dev/null 2>&1 || true; docker info >/dev/null && docker compose version >/dev/null' || { echo 'mail-staging needs Docker and Compose installed and running.' >&2; exit 1; }
guest_root=$(lxc exec "$vm" -- mktemp -d /tmp/hanasand-mail-stage.XXXXXX)
git -C "$repo" archive "$mail_revision" | gzip -1 > "$host_root/mail.tar.gz"
git -C "$identity_repo" archive "$identity_revision" | gzip -1 > "$host_root/identity.tar.gz"
lxc file push "$host_root/mail.tar.gz" "$vm$guest_root/mail.tar.gz"
lxc file push "$host_root/identity.tar.gz" "$vm$guest_root/identity.tar.gz"
lxc exec "$vm" -- bash -lc "mkdir -p '$guest_root/mail' '$guest_root/identity' && tar -xzf '$guest_root/mail.tar.gz' -C '$guest_root/mail' && tar -xzf '$guest_root/identity.tar.gz' -C '$guest_root/identity' && bash '$guest_root/mail/scripts/run-mail-staging-checks.sh' '$guest_root'"
printf 'mail-staging passed Mail %s against live Identity source %s.\n' "$mail_revision" "$identity_revision"
