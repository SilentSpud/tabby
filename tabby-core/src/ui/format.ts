import filesize from 'filesize'

/**
 * Human-readable byte size, same output as the `| filesize` pipe of
 * ngx-filesize (which wraps the `filesize` package with its defaults): `1.54 kB`, `3 MB`.
 */
export function formatFileSize (bytes: number | null | undefined, options: Record<string, unknown> = {}): string {
    if (bytes === null || bytes === undefined || isNaN(bytes)) {
        return ''
    }
    return filesize(bytes, options as any) as string
}
