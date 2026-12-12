import { cookies } from 'next/headers'
import type { LucideIcon } from 'lucide-react'
import { Header, Sidebar } from 'hanasand'
import {
    Activity, AlarmClockCheck, BookOpen, ChevronDown, Code2, FileJson, FolderKanban,
    Gauge, House, ListFilter, Mail, Menu, Network, Radar, Search, Server, ShieldAlert,
    ShieldCheck, UserRound,
} from 'lucide-react'
import MailThemeToggle from './mailThemeToggle'
import MailSidebarLayout from './mailSidebarLayout'
import MailDashboardNavigation from './mailDashboardNavigation'

const mainSite = 'https://hanasand.com'

const topNavigation: { label: string, items: [label: string, href: string, icon: LucideIcon][] }[] = [
    { label: 'Product', items: [
        ['Dark Web Monitoring', '/findings', Activity],
        ['Security Monitoring', '/solutions/security-monitoring', ShieldAlert],
        ['Security Scanner', '/solutions/scanner', ShieldCheck],
        ['Threat Search', '/ti', Radar],
        ['Sandbox', '/sandbox', Network],
        ['Organizations', '/organizations', FolderKanban],
    ] },
    { label: 'Developers', items: [
        ['API overview', '/developers', Code2],
        ['API keys and onboarding', '/developers#api-access', ShieldCheck],
        ['API reference', '/developers#endpoints', BookOpen],
        ['TypeScript client', '/developers#clients', Code2],
        ['OpenAPI JSON', '/api/openapi', FileJson],
    ] },
    { label: 'Resources', items: [
        ['Status', '/status', Activity],
        ['Service Checks', '/status/checks', Gauge],
        ['Hash lookup', '/hash', Search],
        ['About Hanasand', '/about', House],
    ] },
]

export default async function MailAppChrome({ children }: { children: React.ReactNode }) {
    const cookieStore = await cookies()
    const userId = cookieStore.get('id')?.value || ''

    return <div className='enterprise-theme flex h-dvh min-h-0 flex-col overflow-hidden bg-ui-canvas text-ui-text'>
        <div data-site-header className='site-chrome z-20 shrink-0 border-b border-ui-border bg-ui-panel px-3 text-ui-text sm:px-5 md:px-10 lg:px-16'>
            <Header
                brandHref={`${mainSite}/dashboard`}
                brandLabel='Hanasand Mail'
                logoSrc='/hanasand-logo-transparent.png'
                links={[]}
                className='mx-auto flex h-18 w-full max-w-7xl items-center justify-between gap-2 sm:gap-5'
                actions={<div className='flex min-w-0 flex-1 items-center justify-end gap-1 sm:gap-2'>
                <nav aria-label='Main navigation' className='mr-auto hidden items-center gap-2 xl:flex'>
                    {topNavigation.map(group => <details key={group.label} className='group relative'>
                        <summary className='flex h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3 text-sm font-semibold text-ui-muted transition hover:bg-ui-raised hover:text-ui-text [&::-webkit-details-marker]:hidden'>
                            {group.label}<ChevronDown className='h-4 w-4 transition group-open:rotate-180' />
                        </summary>
                        <div className='absolute left-0 top-12 z-30 grid w-80 gap-1 rounded-lg border border-ui-border bg-ui-panel p-2 shadow-xl'>
                            {group.items.map(([label, href, Icon]) => <a key={href} href={`${mainSite}${href}`} className='flex min-h-11 items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-ui-text transition hover:bg-ui-raised'>
                                <Icon className='h-4 w-4 shrink-0 text-ui-muted' />{label}
                            </a>)}
                        </div>
                    </details>)}
                    <a href={`${mainSite}/pricing`} className='inline-flex h-10 min-w-20 items-center justify-center rounded-lg px-3 text-sm font-semibold text-ui-muted transition hover:bg-ui-raised hover:text-ui-text'>Pricing</a>
                </nav>
                <div className='flex min-w-0 flex-1 items-center justify-end gap-1 sm:gap-2'>
                    <a href={`${mainSite}/dashboard`} aria-label='Search Hanasand' className='hidden h-10 min-w-36 items-center gap-2 rounded-lg border border-ui-border px-3 text-sm font-semibold text-ui-muted transition hover:bg-ui-raised hover:text-ui-text md:inline-flex'>
                        <Search className='h-4 w-4' />Search <kbd className='ml-auto rounded border border-ui-border px-1.5 py-0.5 text-[10px]'>Cmd K</kbd>
                    </a>
                    <a href={`${mainSite}/support`} className='hidden h-10 min-w-20 items-center justify-center rounded-lg px-3 text-sm font-semibold text-ui-muted transition hover:bg-ui-raised hover:text-ui-text lg:inline-flex'>Support</a>
                    <MailThemeToggle />
                    <a href={`${mainSite}/dashboard`} className='hidden h-11 items-center gap-2 rounded-lg border border-ui-border px-3 text-sm font-semibold text-ui-muted transition hover:bg-ui-raised hover:text-ui-text sm:inline-flex sm:px-4'>Dashboard</a>
                    <details className='relative'>
                        <summary aria-label='Account options' className='grid h-10 w-10 cursor-pointer list-none place-items-center rounded-lg border border-ui-border text-ui-muted hover:bg-ui-raised hover:text-ui-text [&::-webkit-details-marker]:hidden'>
                            <UserRound className='h-5 w-5' />
                        </summary>
                        <div className='absolute right-0 top-12 z-30 grid w-60 gap-2 rounded-lg border border-ui-border bg-ui-panel p-3 text-sm text-ui-text shadow-xl'>
                            <p className='truncate px-2 py-1 font-mono text-xs text-ui-muted'>@{userId || 'account'}</p>
                            <div role='separator' className='border-t border-ui-border' />
                            <a href={`${mainSite}/profile/${encodeURIComponent(userId)}`} className='rounded-lg p-2 hover:bg-ui-raised'>Profile</a>
                            <a href={`${mainSite}/logout`} className='rounded-lg p-2 hover:bg-ui-raised'>Sign out</a>
                        </div>
                    </details>
                    <details className='relative xl:hidden'>
                        <summary aria-label='Open navigation' className='grid h-10 w-10 cursor-pointer list-none place-items-center rounded-lg border border-ui-border text-ui-muted hover:bg-ui-raised hover:text-ui-text [&::-webkit-details-marker]:hidden'><Menu className='h-4 w-4' /></summary>
                        <div className='absolute right-0 top-12 z-30 max-h-[calc(100dvh-6rem)] w-72 overflow-y-auto rounded-lg border border-ui-border bg-ui-panel p-2 shadow-xl'>
                            {topNavigation.map(group => <details key={group.label} className='group'>
                                <summary className='flex min-h-11 cursor-pointer list-none items-center justify-between rounded-lg px-3 text-sm font-semibold hover:bg-ui-raised [&::-webkit-details-marker]:hidden'>{group.label}<ChevronDown className='h-4 w-4 transition group-open:rotate-180' /></summary>
                                {group.items.map(([label, href]) => <a key={href} href={`${mainSite}${href}`} className='block rounded-lg px-5 py-2 text-sm text-ui-text hover:bg-ui-raised'>{label}</a>)}
                            </details>)}
                            <a href={`${mainSite}/pricing`} className='block rounded-lg px-3 py-2 text-sm font-semibold hover:bg-ui-raised'>Pricing</a>
                            <a href={`${mainSite}/support`} className='block rounded-lg px-3 py-2 text-sm font-semibold hover:bg-ui-raised'>Support</a>
                        </div>
                    </details>
                </div>
                </div>}
            />
        </div>
        <MailSidebarLayout sidebar={
            <Sidebar aria-label='Dashboard sidebar' className='site-chrome dashboard-sidebar-sticky hidden min-h-0 overflow-y-auto rounded-lg border border-ui-border bg-ui-panel p-2 text-ui-text shadow-sm shadow-ui-canvas/10 lg:block lg:w-72'>
                <MailDashboardNavigation />
            </Sidebar>
        }>{children}</MailSidebarLayout>
    </div>
}
