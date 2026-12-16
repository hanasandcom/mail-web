'use client'

import { createPortal } from 'react-dom'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Activity, AlarmClockCheck, BookOpen, ChevronDown, ChevronsUp, Code2, FolderKanban, House, ListFilter, Mail, PanelLeftClose, PanelLeftOpen, Search, Server, ShieldAlert, ShieldCheck, UserRound, type LucideIcon } from 'lucide-react'

type Item = { label: string, href?: string, items?: Item[] }
type Preview = { section: Item, anchorTop: number, left: number, top: number, maxHeight: number }
const endpoint = 'https://hanasand.com/api/dashboard-navigation'
const icons: Record<string, LucideIcon> = { 'Security & intelligence': ShieldCheck, 'Logs & rules': ListFilter, Infrastructure: Server, Automation: AlarmClockCheck, Content: BookOpen, Communication: Mail, Organization: FolderKanban, Administration: ShieldAlert, Resources: Code2, Account: UserRound, Monitoring: Activity }

function NavigationItems({ items, depth = 0, expanded, setExpanded, query }: { items: Item[], depth?: number, expanded: Set<string>, setExpanded: (label: string) => void, query: string }) {
    return <>{items.map(item => item.items ? <details key={item.label} open={query ? true : expanded.has(item.label)} onToggle={event => {
        if ((event.currentTarget as HTMLDetailsElement).open !== expanded.has(item.label)) setExpanded(item.label)
    }} className={depth === 0 ? 'group min-w-0 border-t border-ui-border/50 pt-1 first:border-0' : 'group min-w-0'}>
        <summary className='flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-md px-2 py-2 text-sm font-semibold leading-5 text-ui-text hover:bg-ui-raised [&::-webkit-details-marker]:hidden'>
            {depth === 0 && (() => { const Icon = icons[item.label] || FolderKanban; return <Icon className='h-4 w-4 shrink-0' /> })()}
            <span className='min-w-0 flex-1'>{item.label}</span><ChevronDown className='h-3.5 w-3.5 shrink-0 text-ui-muted group-open:rotate-180' />
        </summary>
        <div className='ml-2 border-l border-ui-border pl-2'><NavigationItems items={item.items} depth={depth + 1} expanded={expanded} setExpanded={setExpanded} query={query} /></div>
    </details> : item.href ? <a key={item.href} href={localHref(item.href)} aria-current={item.href === '/mail' ? 'page' : undefined} className={`flex min-h-10 items-center rounded-lg px-3 text-sm ${item.href === '/mail' ? 'bg-ui-raised font-semibold text-ui-text' : 'text-ui-muted hover:bg-ui-raised hover:text-ui-text'}`}>{item.label}</a> : null)}</>
}

function localHref(href: string) { return href === '/mail' ? '/' : `https://hanasand.com${href}` }

function FlyoutItems({ items, depth = 0 }: { items: Item[], depth?: number }) {
    return <div className='grid gap-0.5'>{items.map(item => item.items
        ? <details key={item.label} className='group py-0.5'>
            <summary className='flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md py-1.5 pr-2 text-sm font-medium text-ui-text hover:bg-ui-raised [&::-webkit-details-marker]:hidden' style={{ paddingLeft: 12 + depth * 12 }}>
                <span className='min-w-0 flex-1'>{item.label}</span><ChevronDown className='h-3.5 w-3.5 shrink-0 -rotate-90 transition-transform group-open:rotate-0' />
            </summary>
            <div className='border-l border-ui-border'><FlyoutItems items={item.items} depth={depth + 1} /></div>
        </details>
        : item.href ? <a key={item.href} href={localHref(item.href)} aria-current={item.href === '/mail' ? 'page' : undefined}
            className={`flex min-h-9 items-center rounded-md py-1.5 pr-3 text-sm leading-5 hover:bg-ui-raised ${item.href === '/mail' ? 'bg-ui-raised font-semibold text-ui-text' : 'text-ui-text'}`}
            style={{ paddingLeft: 12 + depth * 12 }}>{item.label}<span aria-hidden='true' className='ml-auto text-base'>›</span></a>
        : null)}</div>
}

function NavigationFlyout({ preview, panelId, panelRef, onMouseEnter, onMouseLeave }: { preview: Preview, panelId: string, panelRef: React.RefObject<HTMLDivElement | null>, onMouseEnter: () => void, onMouseLeave: () => void }) {
    if (typeof document === 'undefined') return null
    return createPortal(<div ref={panelRef} id={panelId} role='region' aria-label={`${preview.section.label} navigation`} onMouseEnter={onMouseEnter} onMouseLeave={onMouseLeave}
        style={{ position: 'fixed', left: preview.left, top: preview.top, maxHeight: preview.maxHeight }}
        className='z-[200] w-72 overflow-y-auto rounded-xl border border-ui-border bg-ui-panel p-2 text-ui-text shadow-xl'>
        <p className='px-3 py-2 text-sm font-semibold'>{preview.section.label}</p>
        <FlyoutItems items={preview.section.items || []} />
    </div>, document.body)
}

export default function MailDashboardNavigation() {
    const [sections, setSections] = useState<Item[] | null>(null)
    const [failed, setFailed] = useState(false)
    const [searchOpen, setSearchOpen] = useState(false)
    const [query, setQuery] = useState('')
    const [collapsed, setCollapsed] = useState(false)
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['Communication']))
    const [preview, setPreview] = useState<Preview | null>(null)
    const searchInput = useRef<HTMLInputElement>(null)
    const panelRef = useRef<HTMLDivElement | null>(null)
    const closeTimer = useRef<number | null>(null)
    const id = useId()
    const panelId = `${id}-navigation-flyout`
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

    function flyoutMinTop() {
        const headerBottom = document.querySelector<HTMLElement>('[data-site-header]')?.getBoundingClientRect().bottom ?? 72
        return headerBottom + 16
    }
    function clearCloseTimer() {
        if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
        closeTimer.current = null
    }
    function showPreview(section: Item, element: HTMLElement) {
        clearCloseTimer()
        const bounds = element.getBoundingClientRect()
        const minTop = flyoutMinTop()
        const maxHeight = Math.max(0, window.innerHeight - minTop - 16)
        setPreview({ section, anchorTop: bounds.top, left: Math.min(bounds.right + 16, window.innerWidth - 304), top: Math.max(minTop, bounds.top), maxHeight })
    }
    function deferPreviewClose() {
        clearCloseTimer()
        closeTimer.current = window.setTimeout(() => setPreview(null), 140)
    }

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
        return () => { controller.abort(); window.removeEventListener('focus', load); clearCloseTimer() }
    }, [])
    useEffect(() => {
        if (!preview) return
        const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setPreview(null) }
        window.addEventListener('keydown', closeOnEscape)
        return () => window.removeEventListener('keydown', closeOnEscape)
    }, [preview])
    useLayoutEffect(() => {
        if (!preview || !panelRef.current) return
        const update = () => {
            const minTop = flyoutMinTop()
            const maxHeight = Math.max(0, window.innerHeight - minTop - 16)
            const height = Math.min(panelRef.current?.scrollHeight ?? maxHeight, maxHeight)
            const top = Math.max(minTop, Math.min(preview.anchorTop, window.innerHeight - 16 - height))
            const left = Math.min(preview.left, window.innerWidth - 304)
            setPreview(current => current && (current.top !== top || current.maxHeight !== maxHeight || current.left !== left) ? { ...current, top, left, maxHeight } : current)
        }
        update()
        window.addEventListener('resize', update)
        return () => window.removeEventListener('resize', update)
    }, [preview])

    return <aside id='mail-dashboard-navigation' aria-label='Dashboard sidebar' className={`site-chrome dashboard-sidebar-sticky hidden h-full min-h-0 rounded-lg border border-ui-border bg-ui-panel text-ui-text shadow-sm shadow-ui-canvas/10 lg:flex ${collapsed ? 'w-16 flex-col overflow-y-auto p-2' : 'w-full flex-col overflow-y-auto p-2 lg:w-58'}`}>
        {collapsed ? <>
            <div className='mb-2 grid shrink-0 justify-items-center gap-1'>
                <a href='https://hanasand.com/dashboard' aria-label='Home' title='Home' className='grid h-10 w-10 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><House className='h-4 w-4' /></a>
                <button type='button' onClick={() => { setCollapsed(false); setSearchOpen(true); requestAnimationFrame(() => searchInput.current?.focus()) }} aria-label='Find a page' title='Find a page' className='grid h-10 w-10 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><Search className='h-4 w-4' /></button>
                <button type='button' onClick={() => { setCollapsed(false); setPreview(null) }} aria-label='Expand sidebar' title='Expand sidebar' aria-expanded={false} aria-controls='mail-dashboard-navigation' className='grid h-10 w-10 place-items-center rounded-lg text-ui-muted hover:bg-ui-raised hover:text-ui-text'><PanelLeftOpen className='h-4 w-4' /></button>
            </div>
            <nav aria-label='Dashboard navigation' onMouseLeave={deferPreviewClose} className='grid shrink-0 gap-1'>
                {sections?.map(section => {
                    const Icon = icons[section.label] || FolderKanban
                    if (section.href) return <a key={section.href} href={localHref(section.href)} aria-label={section.label} title={section.label} className='grid h-10 w-10 place-items-center rounded-md text-ui-muted hover:bg-ui-raised hover:text-ui-text'><Icon className='h-4 w-4' /></a>
                    return <button key={section.label} type='button' aria-label={`Open ${section.label}`} aria-expanded={preview?.section.label === section.label} aria-controls={panelId} title={section.label}
                        onMouseEnter={event => showPreview(section, event.currentTarget)} onFocus={event => showPreview(section, event.currentTarget)}
                        onClick={event => showPreview(section, event.currentTarget)}
                        className={`relative grid h-10 w-10 place-items-center rounded-md text-ui-muted hover:bg-ui-raised hover:text-ui-text focus-visible:outline-2 focus-visible:outline-ui-primary ${preview?.section.label === section.label ? 'bg-ui-raised text-ui-text' : ''}`}><Icon className='h-4 w-4' /></button>
                })}
                {failed && <a href='https://hanasand.com/dashboard' title='Dashboard' aria-label='Dashboard' className='grid h-10 w-10 place-items-center rounded-md text-ui-muted hover:bg-ui-raised'><FolderKanban className='h-4 w-4' /></a>}
            </nav>
        </> : <>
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
                {sections ? matches ? <div aria-label='Navigation search results'><p role='status' className='px-2 py-1 text-xs text-ui-muted'>{matchingLinks.length} matching pages</p>{matchingLinks.map(item => <div key={item.href} className='mb-2'><p className='px-2 text-[10px] text-ui-muted'>{item.parents.join(' › ')}</p><a href={localHref(item.href)} className={`flex min-h-10 items-center rounded-lg px-3 text-sm ${item.href === '/mail' ? 'bg-ui-raised font-semibold text-ui-text' : 'text-ui-muted hover:bg-ui-raised hover:text-ui-text'}`}>{item.label}</a></div>)}</div> : <NavigationItems items={sections} expanded={expanded} setExpanded={toggleExpanded} query={query} /> : <p role='status' className='p-3 text-sm text-ui-muted'>{failed ? 'Navigation unavailable. Open the dashboard to continue.' : 'Loading navigation…'}</p>}
                {failed && <a href='https://hanasand.com/dashboard' className='flex items-center gap-2 p-3 text-sm text-ui-text'><FolderKanban className='h-4 w-4' />Dashboard</a>}
            </nav>
        </>}
        {collapsed && preview && <NavigationFlyout preview={preview} panelId={panelId} panelRef={panelRef} onMouseEnter={clearCloseTimer} onMouseLeave={deferPreviewClose} />}
    </aside>
}
