#!/usr/bin/env bash
set -euo pipefail
root=${1:?guest staging root required}
[[ "$root" == /tmp/hanasand-mail-stage.* ]] || { echo 'Refusing non-staging root.' >&2; exit 1; }
test -f "$root/mail/api/tests/session-device-proof.postgres.test.ts"
test -f "$root/identity/migrations/006_session_device_proof.sql"

# The existing API staging Compose file uses synthetic credentials and has no
# access to production data. It removes its database volume on exit.
bash "$root/mail/api/scripts/test-staging.sh"

network=mail-staging-proof
db=mail-staging-proof-db
runner=mail-staging-proof-runner
docker network inspect "$network" >/dev/null 2>&1 && { echo 'Stale staging network exists.' >&2; exit 1; }
docker inspect "$db" >/dev/null 2>&1 && { echo 'Stale staging database exists.' >&2; exit 1; }
cleanup() {
    result=$?
    trap - EXIT
    docker rm -f "$runner" "$db" >/dev/null 2>&1 || true
    docker network rm "$network" >/dev/null 2>&1 || true
    exit "$result"
}
trap cleanup EXIT
cat > "$root/Dockerfile.proof" <<'DOCKERFILE'
FROM oven/bun:1.3.11
WORKDIR /identity
COPY identity/ .
RUN bun install --frozen-lockfile
WORKDIR /mail/api
COPY mail/api/ .
RUN bun install --frozen-lockfile
WORKDIR /identity
DOCKERFILE
docker build -q -f "$root/Dockerfile.proof" -t mail-staging-proof:current "$root" >/dev/null
docker network create --internal "$network" >/dev/null
docker run -d --name "$db" --network "$network" --network-alias mail-bound-proof-db --memory 384m --cpus 1 --tmpfs /var/lib/postgresql/data:rw,size=512m -e POSTGRES_DB=mail_device_proof_stage -e POSTGRES_USER=synthetic -e POSTGRES_PASSWORD=synthetic-local-only postgres:16-alpine >/dev/null
for attempt in $(seq 1 30); do
    if docker exec "$db" pg_isready -U synthetic -d mail_device_proof_stage >/dev/null 2>&1; then break; fi
    if test "$attempt" = 30; then echo 'Mail staging database did not become ready.' >&2; exit 1; fi
    sleep 1
done
docker run --rm --name "$runner" --network "$network" --memory 768m --cpus 2 \
    -e RUN_MAIL_IDENTITY_DB_TESTS=1 -e IDENTITY_SOURCE_DIR=/identity -e AUTH_SERVICE_ONLY=1 \
    -e DB_HOST=mail-bound-proof-db -e DB_POOL_HOST=mail-bound-proof-db -e DB_PORT=5432 -e DB_POOL_PORT=5432 \
    -e DB=mail_device_proof_stage -e DB_NAME=mail_device_proof_stage -e DB_USER=synthetic -e DB_PASSWORD=synthetic-local-only \
    -e HANASAND_IDENTITY_SERVICE_TOKEN=synthetic-mail-proof-service-token \
    mail-staging-proof:current bun test /mail/api/tests/session-device-proof.postgres.test.ts
