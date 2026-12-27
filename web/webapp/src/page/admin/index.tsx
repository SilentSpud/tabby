// `/admin/*`: the web admin zone (plan §3.7). Every call is refused server-side for non-staff; the layout only
// decides what to show.
import { Show, createSignal, onCleanup } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { admin } from '../api'
import { tr } from '../i18n'
import type { Icon } from '../icons'
import type { AdminUser } from '../types'
import { Nf, createQuery } from '../ui'
import { Audit } from './audit'
import { Duplicates } from './duplicates'
import { Gateways } from './gateways'
import { Profiles } from './profiles'
import { Roles } from './roles'
import { AdminMe, NavigateContext } from './shared'
import { User, Users } from './users'

export function AdminZone () {
    const me = createQuery(() => null, admin.me)
    return <>
        <Show when={me.error()}><Refused message={me.error()!} /></Show>
        <Show keyed when={me.data()}>{user => <Layout me={user} />}</Show>
    </>
}

function Layout (props: { me: AdminUser }) {
    const [path, setPath] = createSignal(location.pathname)
    const onPopState = () => setPath(location.pathname)
    window.addEventListener('popstate', onPopState)
    onCleanup(() => window.removeEventListener('popstate', onPopState))
    const navigate = (to: string) => {
        history.pushState(null, '', to)
        setPath(to)
    }
    // Links inside the zone switch pages without a reload; the rest, and new tabs, stay the browser's
    const onClick = (e: MouseEvent) => {
        const link = (e.target as Element).closest('a')
        if (!link || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !link.getAttribute('href')?.startsWith('/admin/')) {
            return
        }
        e.preventDefault()
        navigate(link.pathname)
    }
    return <AdminMe value={props.me}><NavigateContext value={navigate}>
        <div class='adm' onClick={onClick}>
            <nav class='adm-rail'>
                <a class='adm-back' href='/' title={tr('admin.back')}><img class='main-logo' src='/logo.svg' alt='Tabby' /></a>
                <div class='adm-rail-title'>{tr('admin.title')}</div>
                <Section path={path()} href='/admin/users' icon='users' label={tr('admin.nav.users')} />
                <Section path={path()} href='/admin/roles' icon='key' label={tr('admin.nav.roles')} />
                <Section path={path()} href='/admin/profiles' icon='plug' label={tr('admin.nav.profiles')} />
                <Section path={path()} href='/admin/duplicates' icon='merge' label={tr('admin.nav.duplicates')} />
                <Section path={path()} href='/admin/gateways' icon='server' label={tr('admin.nav.gateways')} />
                <Section path={path()} href='/admin/audit' icon='history' label={tr('admin.nav.audit')} />
                <div class='grow' />
                <div class='adm-rail-me mono'>{props.me.username}</div>
            </nav>
            <main class='adm-main'>
                <Show keyed when={path()}>{current => page(current)}</Show>
            </main>
        </div>
    </NavigateContext></AdminMe>
}

/** The server answers 404 for any other path */
function page (path: string): JSX.Element {
    const [, , section, id] = path.split('/')
    switch (section) {
        case 'roles': return <Roles />
        case 'profiles': return <Profiles />
        case 'duplicates': return <Duplicates />
        case 'gateways': return <Gateways />
        case 'audit': return <Audit />
        default: return id ? <User id={Number(id) || 0} /> : <Users />
    }
}

function Section (props: { path: string, href: string, icon: Icon, label: string }) {
    const current = () => props.path === props.href || props.path.startsWith(`${props.href}/`)
    return <a class='adm-rail-item' href={props.href} aria-current={current() ? 'page' : undefined}>
        <Nf i={props.icon} />
        <span>{props.label}</span>
    </a>
}

function Refused (props: { message: string }) {
    return <div class='center-page'>
        <div class='center-box'>
            <h3>{tr('admin.title')}</h3>
            <p>{props.message}</p>
            <p class='text-muted'>{tr('admin.refused')}</p>
            <a class='btn btn-secondary' href='/'><Nf i='back' /><span>{tr('common.back_to_tabby')}</span></a>
        </div>
    </div>
}
