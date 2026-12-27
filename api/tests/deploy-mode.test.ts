import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
        proxy_pass http://127.0.0.1:13183;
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
        const config = join(root, 'nginx.conf'), runtime = join(root, 'runtime.env'), log = join(root, 'commands.log')
        writeFileSync(config, other + mail)
        writeFileSync(join(root, 'api/compose.example.yml'), 'services: {}\n')
        writeFileSync(join(root, 'api/scripts/test-staging.sh'), `#!/usr/bin/env bash\nset -euo pipefail\nprintf '%s\\n' 'mail-api-staging' >> \"$MOCK_LOG\"\n[[ \"\${MOCK_STAGE_FAIL:-}\" != 1 ]]`, { mode: 0o755 })
                writeFileSync(runtime, `BROWSER_REPUTATION_LOOKUP_TOKEN=${'a'.repeat(64)}\nMAIL_API_IPV4_ADDRESS_8085=10.0.0.5\nMAIL_API_IPV4_ADDRESS_8086=10.0.0.6\n`)
        const shim = (name: string, body: string) => writeFileSync(join(root, 'bin', name), `#!/usr/bin/env bash\nset -euo pipefail\nprintf '%s\\n' '${name} '"$*" >> "$MOCK_LOG"\n${body}\n`, { mode: 0o755 })
        shim('git', `case "$*" in
            *--show-toplevel*) echo "$MOCK_ROOT";;
            *--show-current*) echo main;;
            *--porcelain*) if [[ \${MOCK_DIRTY:-} == 1 ]]; then echo ' M protected.txt'; fi;;
            *'rev-parse HEAD'*) echo synthetic-revision;;
            *) exit 1;;
        esac`)
        shim('flock', 'exit 0')
        shim('sleep', 'exit 0')
        shim('docker', `case "$*" in
            *'ps -q mail-api'*) echo synthetic-mail-api;;
            *'inspect -f'*) echo healthy;;
            *'openresty -T'*) cat "$HANASAND_MAIL_NGINX_CONFIG";;
            *'openresty -t'*)
                if [[ \${MOCK_NGINX_FAIL:-} == 1 && ! -f "$MOCK_ROOT/nginx-failed" ]]; then touch "$MOCK_ROOT/nginx-failed"; exit 1; fi;;
            *'run -d'*)
                if [[ \${MOCK_FINAL_UI_BIND_FAIL:-} == 1 && "$*" == *'127.0.0.1:10010:3000'* ]]; then exit 1; fi
                echo synthetic-container;;
        esac`)
        shim('curl', `if [[ "$*" == *--write-out* ]]; then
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
        return { status: child.exitCode, config: readFileSync(config, 'utf8'), commands: (() => { try { return readFileSync(log, 'utf8') } catch { return '' } })(), output: child.stdout.toString(), error: child.stderr.toString() }
    } finally { rmSync(root, { recursive: true, force: true }) }
}
test('default deploy still provisions, builds and switches UI and retires the previous API', () => {
    const result = run([])
    expect(result.status).toBe(0)
    expect(result.commands).toContain('bun run provision:shared-mailboxes')
    expect(result.commands).toContain('docker build --pull')
    expect(result.commands).toContain('docker stop hanasand_mail_ui')
    expect(result.commands).toContain('docker rename hanasand_mail_ui hanasand_mail_ui_previous')
    expect(result.commands).toContain('docker rename hanasand_mail_ui_next hanasand_mail_ui')
    expect(result.commands).toContain('--project-name hanasand-mail-api-8085')
    expect(result.config).toContain('proxy_pass http://127.0.0.1:10010;')
    expect(result.commands.indexOf('mail-api-staging')).toBeLessThan(result.commands.indexOf('docker build --pull'))
    expect(result.config).not.toContain('location ^~ /api/auth/')
    expect(result.config).not.toContain('/api/auth/sso/start')
    expect(result.config.startsWith(other)).toBe(true)
})
test('canonical UI bind failure restores the previous container on port 10010', () => {
    const result = run([], { MOCK_FINAL_UI_BIND_FAIL: '1' })
    expect(result.status).not.toBe(0)
    expect(result.config).toBe(other + mail)
    expect(result.commands).toContain('docker rename hanasand_mail_ui_previous hanasand_mail_ui')
    expect(result.commands).toContain('docker start hanasand_mail_ui')
    expect(result.commands).toContain('down')
})
test('UI deploy retries the Identity redirect smoke check while OpenResty reload propagates', () => {
    const result = run([], { MOCK_REDIRECT_DELAY: '1' })
    expect(result.status).toBe(0)
    const redirectChecks = result.commands.split('\n').filter(line => line.includes('/?expired=true'))
    expect(redirectChecks.length).toBeGreaterThan(1)
})
test('API-only keeps UI and old API, changes the Mail API route, removes legacy Mail auth proxies, and preserves readiness checks', () => {
    const result = run(['--api-only'])
    expect(result.status).toBe(0)
    const expectedMail = mail.replace(/    location \^~ \/api\/auth\/ \{[\s\S]*?    \}\n/, '')
        .replaceAll('http://127.0.0.1:10085;', 'http://127.0.0.1:10086;')
    expect(result.config).toBe(other + expectedMail)
    expect(result.commands).not.toContain('provision:shared-mailboxes')
    expect(result.commands).not.toContain('hanasand_mail_ui')
    expect(result.commands).not.toContain('docker build --pull')
    expect(result.commands).not.toContain('--project-name hanasand-mail-api-8085')
    for (const check of ['flock -x 9', 'compose --project-name hanasand-mail-api-8086', 'BROWSER_REPUTATION_LOOKUP_URL', '/jmap/session', 'http://127.0.0.1:13183/ready', 'openresty -t', 'openresty -s reload', 'Access-Control-Request-Headers: authorization,content-type,dpop,id']) expect(result.commands).toContain(check)
    expect(result.output).toContain('UI unchanged, previous API retained on port 10085; rollback config')
})
test('API-only restores the previous config on nginx rejection without removing UI or old API', () => {
    const result = run(['--api-only'], { MOCK_NGINX_FAIL: '1' })
    expect(result.status).not.toBe(0)
    expect(result.config).toBe(other + mail)
    expect(result.commands).not.toContain('hanasand_mail_ui')
    expect(result.commands).not.toContain('--project-name hanasand-mail-api-8085')
    expect(result.commands).toContain('openresty -s reload')
    expect(result.commands).toContain('down')
})
test('unknown modes and protected dirty checkouts fail before Docker mutations', () => {
    for (const result of [run(['--unknown']), run(['--api-only'], { MOCK_DIRTY: '1' }), run(['--api-only'], { MOCK_STAGE_FAIL: '1' })]) {
        expect(result.status).not.toBe(0)
        expect(result.commands).not.toMatch(/docker (build|run|exec|rm|rename|compose)/)
        expect(result.config).toBe(other + mail)
    }
})
