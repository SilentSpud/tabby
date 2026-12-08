import { Injectable } from '@angular/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { Backend, FileProvider } from 'tabby-core'

@Injectable()
export class TauriFileProvider extends FileProvider {
    name = 'Filesystem'

    constructor (private backend: Backend) {
        super()
    }

    async selectAndStoreFile (description: string): Promise<string> {
        const result = await openDialog({ title: `Select ${description}`, multiple: false, directory: false })
        const path = Array.isArray(result) ? result[0] : result
        if (!path) {
            throw new Error('canceled')
        }
        return `file://${path}`
    }

    async retrieveFile (key: string): Promise<Uint8Array> {
        if (key.startsWith('file://')) {
            key = key.substring('file://'.length)
        } else if (key.includes('://')) {
            throw new Error('Incorrect type')
        }
        return this.backend.fs.readFile(key)
    }
}
