'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlarmClockCheck, BookOpen, ChevronDown, ChevronsUp, Code2, FolderKanban, House, ListFilter, Mail, PanelLeftClose, PanelLeftOpen, Search, Server, ShieldAlert, ShieldCheck, UserRound, type LucideIcon } from 'lucide-react'

type Item = { label: string, href?: string, items?: Item[] }
const endpoint = 'https://hanasand.com/api/dashboard-navigation'
const icons: Record<string, LucideIcon> = { 'Security & intelligence': ShieldCheck, 'Logs & rules': ListFilter, Infrastructure: Server, Automation: AlarmClockCheck, Content: BookOpen, Communication: Mail, Organization: FolderKanban, Administration: ShieldAlert, Resources: Code2, Account: UserRound, Monitoring: Activity }

function NavigationItems({ items, depth = 0, expanded, setExpanded, query }: { items: Item[], depth?: number, expanded: Set<string>, setExpanded: (label: string) => void, query: string }) {
    return <>{items.map(item => item.items ? <details key={item.label} open={query ? true : expanded.has(item.label)} onToggle={event => {
        if ((event.currentTarget as HTMLDetailsElement).open !== expanded.has(item.label)) setExpanded(item.label)
    }} className='group border-b border-ui-border/70 py-1 last:border-b-0'>
        <summary className='flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-2 text-sm font-semibold text-ui-text hover:bg-ui-raised [&::-webkit-details-marker]:hidden'>
            {depth === 0 && (() => { const Icon = icons[item.label] || FolderKanban; return <Icon className='h-5 w-5 shrink-0' /> })()}
            <span className='min-w-0 flex-1'>{item.label}</span><ChevronDown className='h-4 w-4 text-ui-muted group-open:rotate-180' />
        </summary>
        <div className='ml-2 border-l border-ui-border pl-2'><NavigationItems items={item.items} depth={depth + 1} expanded={expanded} setExpanded={setExpanded} query={query} /></div>
    </details> : item.href ? <a key={item.href} href={item.href === '/mail' ? '/' : `https://hanasand.com${item.href}`} aria-current={item.href === '/mail' ? 'page' : undefined} className={`flex min-h-10 items-center rounded-lg px-3 text-sm ${item.href === '/mail' ? 'bg-ui-raised font-semibold text-ui-text' : 'text-ui-muted hover:bg-ui-raised hover:text-ui-text'}`}>{item.label}</a> : null)}</>
}

export default function MailDashboardNavigation() {
    const [sections, setSections] = useState<Item[] | null>(null)
    const [failed, setFailed] = useState(false)
    const [searchOpen, setSearchOpen] = useState(false)
    const [query, setQuery] = useState('')
    const [collapsed, setCollapsed] = useState(false)
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['Communication']))
    const searchInput = useRef<HTMLInputElement>(null)
    const links = useMemo(() => {
        const found: Array<{ label: string; href: string; parents: string[] }> = []
        const visit = (items: Item[], parents: string[] = []) => items.forEach(item => {
            if (item.href) found.push({ label: item.label, href: item.href, parents })
            else if (item.items) visit(item.items, [...parents, item.label])
        })
        if (sections) visit(sections)
        return found
    }, [sections])
    const matches = query.trim().toLocaleLowerCase()
    const matchingLinks = matches ? links.filter(item => [...item.parents, item.label].join(' ').toLocaleLowerCase().includes(matches)) : []
    const toggleExpanded = (label: string) => setExpanded(current => {
        const next = new Set(current)
        if (next.has(label)) next.delete(label)
        else next.add(label)
        return next
    })
    const mailHrefs = new Set(links.filter(item => item.label === 'Mail').map(item => item.href))
    const activeParents = links.find(item => mailHrefs.has(item.href))?.parents ?? ['Communication']
    useEffect(() => { setExpanded(current => new Set([...current, ...activeParents])) }, [sections])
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
    if (collapsed) return <button type='button' onClick={() => setCollapsed(false)} aria-label='Expand sidebar' title='Expand sidebar' aria-expanded={false} aria-controls='mail-dashboard-navigation' className='grid h-10 w-10 place-items-center rounded-lg border border-ui-border bg-ui-panel text-ui-muted hover:bg-ui-raised hover:text-ui-text'><PanelLeftOpen className='h-4 w-4' /></button>
    return <aside id='mail-dashboard-navigation' aria-label='Dashboard sidebar' style={{ marginTop: '2rem', maxHeight: 'calc(100% - 3rem)' }} className='site-chrome dashboard-sidebar-sticky hidden min-h-0 w-full overflow-y-auto rounded-lg border border-ui-border bg-ui-panel p-2 text-ui-text shadow-sm shadow-ui-canvas/10 lg:block lg:w-58'>
        <div className='mb-2 flex items-center justify-between px-2'>
            <a href='https://hanasand.com/dashboard' aria-label='Home' title='Home' className='grid h-10 w-10 shrink-0 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><House className='h-4 w-4' /></a>
            <div className='flex shrink-0 items-center'>
                {expanded.size > 0 && <button type='button' onClick={() => setExpanded(new Set())} aria-label='Collapse all menus' title='Collapse all menus' className='grid h-10 w-10 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><ChevronsUp className='h-4 w-4' /></button>}
                <button type='button' onClick={() => { const opening = !searchOpen; setSearchOpen(opening); setQuery(''); if (opening) requestAnimationFrame(() => searchInput.current?.focus()) }} aria-label={searchOpen ? 'Close page search' : 'Find a page'} title={searchOpen ? 'Close page search' : 'Find a page'} className='grid h-10 w-10 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><Search className='h-4 w-4' /></button>
                <button type='button' onClick={() => setCollapsed(true)} aria-label='Collapse sidebar' title='Collapse sidebar' aria-expanded={true} aria-controls='mail-dashboard-navigation' className='grid h-10 w-10 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><PanelLeftClose className='h-4 w-4' /></button>
            </div>
        </div>
        {searchOpen && <div className='relative mb-2'><Search className='pointer-events-none absolute left-2 top-3 h-4 w-4 text-ui-muted' /><input ref={searchInput} type='search' aria-label='Find a page' placeholder='Find a page…' value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { setQuery(''); setSearchOpen(false) } }} className='h-10 w-full min-w-0 rounded-md border border-ui-border bg-ui-canvas pl-8 pr-2 text-sm text-ui-text placeholder:text-ui-muted focus-visible:outline-2 focus-visible:outline-ui-primary' /></div>}
        <nav aria-label='Dashboard navigation' className='grid gap-0.5'>
            {sections ? matches ? <div aria-label='Navigation search results'><p role='status' className='px-2 py-1 text-xs text-ui-muted'>{matchingLinks.length} matching pages</p>{matchingLinks.map(item => <div key={item.href} className='mb-2'><p className='px-2 text-[10px] text-ui-muted'>{item.parents.join(' › ')}</p><a href={item.href === '/mail' ? '/' : `https://hanasand.com${item.href}`} className={`flex min-h-10 items-center rounded-lg px-3 text-sm ${item.href === '/mail' ? 'bg-ui-raised font-semibold text-ui-text' : 'text-ui-muted hover:bg-ui-raised hover:text-ui-text'}`}>{item.label}</a></div>)}</div> : <NavigationItems items={sections} expanded={expanded} setExpanded={toggleExpanded} query={query} /> : <p role='status' className='p-3 text-sm text-ui-muted'>{failed ? 'Navigation unavailable. Open the dashboard to continue.' : 'Loading navigation…'}</p>}
            {failed && <a href='https://hanasand.com/dashboard' className='flex items-center gap-2 p-3 text-sm text-ui-text'><FolderKanban className='h-4 w-4' />Dashboard</a>}
        </nav>
    </aside>
}
