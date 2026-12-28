import deepClone from 'clone-deep'
import { Injectable, Injector } from '../di'
import { BaseTabComponent } from '../components/baseTab.component'
import { TabRecoveryService } from './tabRecovery.service'

/** A tab class; its constructor arguments are resolved by dependency injection. */
export interface TabComponentType<T extends BaseTabComponent> {
    new (...args: any[]): T
}

/** What is needed to create a tab: its class and the properties to set on it. */
export interface NewTabParameters<T extends BaseTabComponent> {
    /**
     * Tab class to be instantiated
     */
    type: TabComponentType<T>

    /**
     * Properties assigned to the new tab instance
     */
    inputs?: Record<string, any>
}

/** Creates tab instances without adding them to the window; use {@link AppService} to show them. */
@Injectable({ providedIn: 'root' })
export class TabsService {
    /** @hidden */
    private constructor (
        private injector: Injector,
        private tabRecovery: TabRecoveryService,
    ) { }

    /**
     * Instantiates a tab class (constructor injection from the root
     * injector) and assigns the given inputs. The view is rendered later,
     * when the tab is first inserted into a container.
     */
    create <T extends BaseTabComponent> (params: NewTabParameters<T>): T {
        const tab = this.injector.instantiate(params.type)
        tab.destroyed$.subscribe(() => tab.ngOnDestroy())
        Object.assign(tab, params.inputs ?? {})
        return tab
    }

    /**
     * Duplicates an existing tab instance (using the tab recovery system)
     */
    async duplicate (tab: BaseTabComponent): Promise<BaseTabComponent|null> {
        const token = await this.tabRecovery.getFullRecoveryToken(tab)
        if (!token) {
            return null
        }
        const dup = await this.tabRecovery.recoverTab(deepClone(token))
        if (dup) {
            return this.create(dup)
        }
        return null
    }
}
