'use client'

import { useState, type ReactNode } from 'react'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'

export default function MailSidebarLayout({ sidebar, children }: { sidebar: ReactNode, children: ReactNode }) {
    const [collapsed, setCollapsed] = useState(false)
    return <div className='grid min-h-0 flex-1 grid-cols-1 gap-2 bg-ui-canvas p-2 lg:grid-cols-[auto_minmax(0,1fr)]'>
        <div className='hidden min-h-0 lg:flex lg:flex-col'>
            <button type='button' onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!collapsed} aria-controls='mail-dashboard-navigation' className='mb-1 grid h-10 w-10 place-items-center rounded-lg border border-ui-border bg-ui-panel text-ui-muted hover:bg-ui-raised hover:text-ui-text'>
                {collapsed ? <PanelLeftOpen className='h-4 w-4' /> : <PanelLeftClose className='h-4 w-4' />}
            </button>
            <div id='mail-dashboard-navigation' hidden={collapsed} className='min-h-0 flex-1'>{sidebar}</div>
        </div>
        <main className='min-h-0 min-w-0 overflow-y-auto overscroll-contain'>{children}</main>
    </div>
}
