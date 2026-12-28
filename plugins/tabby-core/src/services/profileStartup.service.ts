import { Injectable, Injector } from '../di'
import { PartialProfile, Profile, ProfileProvider } from '../api/profileProvider'

/** How long a profile announced by expect() is waited for to start before its dependents go on without it */
export const PROFILE_EXPECT_TIMEOUT = 15000

/** Why waiting for a profile's start ended early */
export class ProfileStartupError extends Error {
    constructor (
        message: string,
        readonly reason: 'failed'|'timeout',
        /** What the awaited start failed with */
        readonly error?: unknown,
    ) {
        super(message)
    }
}

/** A start in progress, from {@link ProfileStartupService.begin} */
export interface ProfileStart {
    /** Reports that the session started. */
    done: () => void
    /** Reports that the start failed, which rejects anything waiting on it. */
    fail: (error: unknown) => void
}

/**
 * Puts items after the ones they depend on and keeps the order otherwise. Members of a loop
 * keep their place: whatever starts them reports the loop
 */
export function orderByDependencies<T> (
    items: T[],
    idOf: (item: T) => string|null|undefined,
    dependenciesOf: (item: T) => string[],
): T[] {
    const byId = new Map<string, T[]>()
    for (const item of items) {
        const id = idOf(item)
        if (id) {
            byId.set(id, [...byId.get(id) ?? [], item])
        }
    }
    const result: T[] = []
    const visiting = new Set<T>()
    const visited = new Set<T>()
    const visit = (item: T) => {
        if (visited.has(item) || visiting.has(item)) {
            return
        }
        visiting.add(item)
        for (const dependency of dependenciesOf(item)) {
            for (const other of byId.get(dependency) ?? []) {
                visit(other)
            }
        }
        visiting.delete(item)
        visited.add(item)
        result.push(item)
    }
    items.forEach(visit)
    return result
}

/**
 * Tracks profiles whose sessions are starting, so that a session going through another one
 * (an SSH jump host) waits for it instead of racing it. See {@link ProfileProvider.getStartupDependencies}
 */
@Injectable({ providedIn: 'root' })
export class ProfileStartupService {
    private starting = new Map<string, Promise<void>>()
    private expected = new Map<string, ReturnType<typeof setTimeout>>()
    private wakers: (() => void)[] = []

    // Providers are looked up late: they may depend on services that use this one
    constructor (private injector: Injector) { }

    /** Ids of the profiles `profile` (with its group's defaults applied) starts through */
    dependenciesOf (profile: PartialProfile<Profile>): string[] {
        const provider = this.injector.getAll(ProfileProvider).find(x => x.id === profile.type)
        return provider?.getStartupDependencies(profile as Profile) ?? []
    }

    /**
     * For profiles about to start together: returns them with their dependencies first, and has
     * the sessions that depend on another one of them wait for it. `profileOf` gives full profiles
     */
    prepareBatch<T> (items: T[], profileOf: (item: T) => PartialProfile<Profile>|null|undefined): T[] {
        const dependencies = new Map(items.map(item => {
            const profile = profileOf(item)
            return [item, profile ? this.dependenciesOf(profile) : []]
        }))
        const idOf = (item: T) => profileOf(item)?.id
        const ids = new Set(items.map(idOf))
        this.expect([...dependencies.values()].flat().filter(id => ids.has(id)))
        return orderByDependencies(items, idOf, item => dependencies.get(item) ?? [])
    }

    /** Announces profiles that will start shortly; waiting for one ends when it starts or after `timeout` */
    expect (ids: Iterable<string>, timeout = PROFILE_EXPECT_TIMEOUT): void {
        for (const id of ids) {
            if (this.starting.has(id)) {
                continue
            }
            clearTimeout(this.expected.get(id))
            this.expected.set(id, setTimeout(() => {
                this.expected.delete(id)
                this.wake()
            }, timeout))
        }
    }

    /** Marks a session of profile `id` as starting until the returned handle ends it */
    begin (id: string): ProfileStart {
        let settle!: (error?: unknown) => void
        const promise = new Promise<void>((resolve, reject) => {
            settle = error => error === undefined ? resolve() : reject(error)
        })
        promise.catch(() => null)
        this.starting.set(id, promise)
        clearTimeout(this.expected.get(id))
        this.expected.delete(id)
        this.wake()
        let ended = false
        const end = (error?: unknown) => {
            if (ended) {
                return
            }
            ended = true
            if (this.starting.get(id) === promise) {
                this.starting.delete(id)
            }
            settle(error)
        }
        return {
            done: () => end(),
            fail: error => end(error ?? new Error('Cancelled')),
        }
    }

    /** Whether a session of profile `id` is starting or expected to */
    isPending (id: string): boolean {
        return this.starting.has(id) || this.expected.has(id)
    }

    /**
     * Waits for a pending start of profile `id`. Resolves with whether one ended successfully, at
     * once when none is pending; rejects with a {@link ProfileStartupError} when it fails or takes over `timeout`
     */
    async waitFor (id: string, timeout: number): Promise<boolean> {
        if (!this.isPending(id)) {
            return false
        }
        let timer: ReturnType<typeof setTimeout>|undefined
        const timedOut = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new ProfileStartupError(`Timed out waiting for ${id}`, 'timeout')), timeout)
        })
        try {
            return await Promise.race([this.waitForStart(id), timedOut])
        } finally {
            clearTimeout(timer)
        }
    }

    private async waitForStart (id: string): Promise<boolean> {
        while (!this.starting.has(id) && this.expected.has(id)) {
            await new Promise<void>(resolve => this.wakers.push(resolve))
        }
        const starting = this.starting.get(id)
        if (!starting) {
            return false
        }
        try {
            await starting
        } catch (error) {
            throw new ProfileStartupError(error?.message ?? String(error), 'failed', error)
        }
        return true
    }

    private wake (): void {
        const wakers = this.wakers
        this.wakers = []
        wakers.forEach(x => x())
    }
}
