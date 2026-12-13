
import { Injectable } from '../di'

import { SelectorModal, SelectorModalProps } from '../components/selectorModal.component.tsx'
import { ModalRef, ModalService } from '../ui/modal'
import { SelectorOption } from '../api/selector'

@Injectable({ providedIn: 'root' })
export class SelectorService {
    private current: ModalRef<any>|null = null

    get active (): boolean {
        return !!this.current
    }

    /** @hidden */
    private constructor (
        private modals: ModalService,
    ) { }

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
