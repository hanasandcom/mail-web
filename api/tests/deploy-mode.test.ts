import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const deploy = resolve(import.meta.dir, '../../scripts/deploy.sh')
const other = `server {
    server_name unrelated.example.test;
    location / { proxy_pass http://127.0.0.1:10085; }
}
`
const mail = `server {
    server_name mail.hanasand.com;
    location = /api/auth/sessions {
        proxy_pass http://hanasand_auth;
        include snippets/proxy-headers.conf;
    }
    location ^~ /api/auth/ {
        proxy_pass http://127.0.0.1:10085;
        include snippets/proxy-headers.conf;
    }
    location ^~ /api/mail/ {
        client_max_body_size 25m;
        proxy_pass http://127.0.0.1:10085;
        include snippets/proxy-headers.conf;
    }
    location / {
        log_by_lua_file /usr/local/openresty/nginx/lua/traffic_logger.lua;
        proxy_pass http://127.0.0.1:10010;
        include snippets/proxy-headers.conf;
    }
}
`
function run(args: string[], env: Record<string, string> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'mail-deploy-mode-'))
    try {
        mkdirSync(join(root, 'bin')); mkdirSync(join(root, 'api/scripts'), { recursive: true }); mkdirSync(join(root, 'scripts'))
        const config = join(root, 'default.conf'), runtime = join(root, 'runtime.env'), log = join(root, 'commands.log')
        writeFileSync(config, other + mail)
        writeFileSync(join(root, 'api/compose.example.yml'), 'services: {}\n')
        writeFileSync(join(root, 'api/scripts/test-staging.sh'), `#!/usr/bin/env bash\nset -euo pipefail\nprintf '%s\\n' 'mail-api-staging' >> \"$MOCK_LOG\"\n[[ \"\${MOCK_STAGE_FAIL:-}\" != 1 ]]`, { mode: 0o755 })
                writeFileSync(runtime, `BROWSER_REPUTATION_LOOKUP_TOKEN=${'a'.repeat(64)}\nMAIL_API_IPV4_ADDRESS_8085=10.0.0.5\nMAIL_API_IPV4_ADDRESS_8086=10.0.0.6\n`)
        const shim = (name: string, body: string) => writeFileSync(join(root, 'bin', name), `#!/usr/bin/env bash\nset -euo pipefail\nprintf '%s\\n' '${name} '"$*" >> "$MOCK_LOG"\n${body}\n`, { mode: 0o755 })
        shim('git', `case "$*" in
            *--git-path*) echo "$MOCK_ROOT/$3";;
            *--show-toplevel*) echo "$MOCK_ROOT";;
            *--show-current*) echo main;;
            *--porcelain*) if [[ \${MOCK_DIRTY:-} == 1 ]]; then echo ' M protected.txt'; fi;;
            *'rev-parse HEAD'*) echo synthetic-revision;;
            *) exit 1;;
        esac`)
        shim('realpath', 'echo "$2"')
        shim('flock', 'exit 0')
        shim('sleep', 'exit 0')
        shim('docker', `case "$*" in
            *'ps -q mail-api'*) echo synthetic-mail-api;;
            *Mounts*) echo "$MOCK_ROOT";;
            *'inspect -f'*) echo healthy;;
            run*) if [[ \${MOCK_BIND_FAIL:-} == 1 ]]; then exit 1; fi;;
        esac`)
        shim('curl', `if [[ "$*" == *"-D -"* ]]; then
            if [[ "$*" == *"/health" ]]; then
                if [[ -f "$MOCK_ROOT/.mail-ui-alt" ]]; then echo "X-Mail-Slot: 3121"; else echo "X-Mail-Slot: 3100"; fi
            elif [[ -f "$MOCK_ROOT/.mail-api-alt" && \${MOCK_ROUTE_FAIL:-} != 1 ]]; then echo "X-Mail-Slot: 3103"
            else echo "X-Mail-Slot: 3101"; fi
        elif [[ "$*" == *--write-out* ]]; then
            if [[ "$*" == *'/?expired=true'* ]]; then
                if [[ \${MOCK_REDIRECT_DELAY:-} == 1 && ! -f "$MOCK_ROOT/redirect-ready" ]]; then touch "$MOCK_ROOT/redirect-ready"; printf 200; else printf '307 https://identity.hanasand.com/login?returnTo=https%%3A%%2F%%2Fmail.hanasand.com%%2F&expired=true'; fi
            else printf 401; fi
        elif [[ "$*" == *'--request OPTIONS'* ]]; then
            printf 'access-control-allow-origin: https://hanasand.com\\r\\n'
        elif [[ "$*" == *'/ready'* ]]; then
            printf '{"service":"identity"}'
        elif [[ "$*" == *'/health'* ]]; then
            printf '{"service":"hanasand-mail"}'
        else
            printf 'Hanasand Mail'
        fi`)
        const child = Bun.spawnSync(['bash', deploy, ...args], { cwd: root, env: { ...process.env, ...env, PATH: `${join(root, 'bin')}:${process.env.PATH}`, MOCK_ROOT: root, MOCK_LOG: log, HANASAND_MAIL_NGINX_CONFIG: config, HANASAND_MAIL_API_ENV_FILE: runtime }, stdout: 'pipe', stderr: 'pipe' })
        return { ui: existsSync(join(root,'.mail-ui-alt')), api: existsSync(join(root,'.mail-api-alt')), status: child.exitCode, config: readFileSync(config, 'utf8'), commands: (() => { try { return readFileSync(log, 'utf8') } catch { return '' } })(), output: child.stdout.toString(), error: child.stderr.toString() }
    } finally { rmSync(root, { recursive: true, force: true }) }
}
for (const mode of ['', '--api-only', '--ui-only', '--prepare']) {
    test('warm deployment preserves active containers and config '+mode, () => {
        const result = run(mode ? [mode] : [], { MOCK_REDIRECT_DELAY: '1' })
        expect(result.status, result.error).toBe(0)
        expect(result.ui).toBe(!mode || mode === '--ui-only')
        expect(result.api).toBe(!mode || mode === '--api-only')
        expect(result.config).toBe(other + mail)
        expect(result.commands).not.toMatch(/docker stop|openresty -s reload|compose .* down/)
        expect(result.commands.includes('provision:shared-mailboxes')).toBe(!mode || mode === '--prepare')
        expect(result.commands.includes('docker build --pull')).toBe(mode !== '--api-only')
        expect(result.commands.includes('/jmap/session')).toBe(mode !== '--ui-only')
        if (mode !== '--prepare') expect(result.commands).toContain('Access-Control-Request-Headers: authorization,content-type,dpop,id')
    })
}
test('missing preparation, failed startup or routing mismatch preserves both live slots', () => {
    for (const result of [run(['--activate']), run([], { MOCK_BIND_FAIL: '1' }), run([], { MOCK_ROUTE_FAIL: '1' })]) {
        expect(result.status).not.toBe(0)
        expect(result.ui || result.api).toBe(false)
    }
})
test('unknown modes and protected dirty checkouts fail before Docker mutations', () => {
    for (const result of [run(['--unknown']), run(['--api-only'], { MOCK_DIRTY: '1' }), run(['--api-only'], { MOCK_STAGE_FAIL: '1' })]) {
        expect(result.status).not.toBe(0)
        expect(result.commands).not.toMatch(/docker (build|run|exec|rm|rename|compose)/)
        expect(result.config).toBe(other + mail)
    }
})
