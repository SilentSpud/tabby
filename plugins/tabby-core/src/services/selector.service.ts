
import { Injectable } from '../di'

import { SelectorModal, SelectorModalProps } from '../components/selectorModal.component.tsx'
import { ModalRef, ModalService } from '../ui/modal'
import { SelectorOption } from '../api/selector'

/** The fuzzy-searchable picker dialog. */
@Injectable({ providedIn: 'root' })
export class SelectorService {
    private current: ModalRef<any>|null = null

    /** Whether a selector is open. */
    get active (): boolean {
        return !!this.current
    }

    /** @hidden */
    private constructor (
        private modals: ModalService,
    ) { }

    /** Opens the picker titled `name` and resolves with the chosen option's `result`; rejects if dismissed. */
    show <T> (name: string, options: SelectorOption<T>[]): Promise<T> {
        const modal = this.modals.open<SelectorModalProps<T>, T>(SelectorModal, { name, options })
        this.current = modal
        const clearCurrent = () => {
            if (this.current === modal) {
                this.current = null
            }
        }
        modal.result.then(clearCurrent, clearCurrent)
        return modal.result as Promise<T>
    }
}
