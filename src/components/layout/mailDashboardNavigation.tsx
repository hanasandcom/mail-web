'use client'

import { useEffect, useState } from 'react'
import { Activity, AlarmClockCheck, BookOpen, ChevronDown, Code2, FolderKanban, ListFilter, Mail, Server, ShieldAlert, ShieldCheck, UserRound, type LucideIcon } from 'lucide-react'

type Item = { label: string, href?: string, items?: Item[] }
const endpoint = 'https://hanasand.com/api/dashboard-navigation'
const icons: Record<string, LucideIcon> = { 'Security & intelligence': ShieldCheck, 'Logs & rules': ListFilter, Infrastructure: Server, Automation: AlarmClockCheck, Content: BookOpen, Communication: Mail, Organization: FolderKanban, Administration: ShieldAlert, Resources: Code2, Account: UserRound, Monitoring: Activity }

function NavigationItems({ items, depth = 0 }: { items: Item[], depth?: number }) {
    return <>{items.map(item => item.items ? <details key={item.label} open={item.label === 'Communication'} className='group border-b border-ui-border/70 py-1 last:border-b-0'>
        <summary className='flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-sm font-semibold text-ui-text hover:bg-ui-raised [&::-webkit-details-marker]:hidden'>
            {depth === 0 && (() => { const Icon = icons[item.label] || FolderKanban; return <Icon className='h-5 w-5 shrink-0' /> })()}
            <span className='min-w-0 flex-1'>{item.label}</span><ChevronDown className='h-4 w-4 text-ui-muted group-open:rotate-180' />
        </summary>
        <div className='ml-2 border-l border-ui-border pl-2'><NavigationItems items={item.items} depth={depth + 1} /></div>
    </details> : item.href ? <a key={item.href} href={item.href === '/mail' ? '/' : `https://hanasand.com${item.href}`} aria-current={item.href === '/mail' ? 'page' : undefined} className={`flex min-h-10 items-center rounded-lg px-3 text-sm ${item.href === '/mail' ? 'bg-ui-raised font-semibold text-ui-text' : 'text-ui-muted hover:bg-ui-raised hover:text-ui-text'}`}>{item.label}</a> : null)}</>
}

export default function MailDashboardNavigation() {
    const [sections, setSections] = useState<Item[] | null>(null)
    const [failed, setFailed] = useState(false)
    useEffect(() => {
        const controller = new AbortController()
        const load = () => { void fetch(endpoint, { credentials: 'include', cache: 'no-store', signal: controller.signal }).then(async response => {
            if (!response.ok) throw new Error('Navigation unavailable')
            const data = await response.json()
            if (!Array.isArray(data.sections)) throw new Error('Invalid navigation')
            setSections(data.sections); setFailed(false)
        }).catch(() => { if (!controller.signal.aborted) setFailed(true) }) }
        load()
        window.addEventListener('focus', load)
        return () => { controller.abort(); window.removeEventListener('focus', load) }
    }, [])
    return <nav aria-label='Dashboard navigation' className='grid gap-0.5'>
        {sections ? <NavigationItems items={sections} /> : <p role='status' className='p-3 text-sm text-ui-muted'>{failed ? 'Navigation unavailable. Open the dashboard to continue.' : 'Loading navigation…'}</p>}
        {failed && <a href='https://hanasand.com/dashboard' className='flex items-center gap-2 p-3 text-sm text-ui-text'><FolderKanban className='h-4 w-4' />Dashboard</a>}
    </nav>
}
