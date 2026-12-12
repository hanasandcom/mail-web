'use client'

import { type ReactNode } from 'react'

export default function MailSidebarLayout({ sidebar, children }: { sidebar: ReactNode, children: ReactNode }) {
    return <div className='grid min-h-0 flex-1 grid-cols-1 gap-2 bg-ui-canvas p-2 lg:grid-cols-[auto_minmax(0,1fr)]'>
        <div className='hidden min-h-0 lg:block'>{sidebar}</div>
        <main className='min-h-0 min-w-0 overflow-y-auto overscroll-contain'>{children}</main>
    </div>
}
