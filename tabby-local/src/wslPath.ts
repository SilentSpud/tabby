/** Rewrite a POSIX guest cwd (e.g. WSL) to a Windows path via fsBase; unchanged otherwise. */
export function resolveGuestCWD (cwd: string | null | undefined, fsBase: string | null | undefined): string | null | undefined {
    if (cwd?.startsWith('/') && fsBase) {
        return fsBase + cwd.replace(/\//g, '\\')
    }
    return cwd
}
