// The site's own pages around the terminal: login, the main view with its dialogs, and the admin zone. The server
// answers each path with the same shell (crates/server/src/ui/page.html), and this fills it in.
import { render } from '@solidjs/web'
import type { JSX } from '@solidjs/web'
import './page.css'
import { loadTranslations } from './i18n'

async function page (): Promise<() => JSX.Element> {
    if (location.pathname === '/login') {
        return (await import('./login')).Login
    }
    // Its own chunk: visitors who never open the admin zone never download it
    if (/^\/admin(\/|$)/.test(location.pathname)) {
        return (await import('./admin')).AdminZone
    }
    return (await import('./mainView')).MainView
}

const [Page] = await Promise.all([page(), loadTranslations()])
render(() => <Page />, document.body)
