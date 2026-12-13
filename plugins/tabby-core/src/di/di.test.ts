import { describe, expect, it, vi } from 'vitest'
import {
    CyclicDependencyError, Inject, InjectFlags, Injectable, InjectionToken, Injector, NoProviderError, Optional,
    PLUGINS, PluginRegistry, Self, SkipSelf, bootstrapPlugins, definePlugin, forwardRef, inject, isPluginDefinition,
    runInInjectionContext, flattenPlugins, getCurrentInjector,
} from './index'

// --- fixtures --------------------------------------------------------------

abstract class ConfigProvider {
    abstract name: string
}

@Injectable({ providedIn: 'root' })
class LogService {
    created = ++LogService.count
    static count = 0
}

@Injectable({ providedIn: 'root' })
class ConfigService {
    constructor (public log: LogService) { }
}

@Injectable()
class CoreConfig extends ConfigProvider {
    name = 'core'
}

@Injectable()
class SSHConfig extends ConfigProvider {
    name = 'ssh'
    constructor (public config: ConfigService) { super() }
}

const BOOTSTRAP_DATA = 'BOOTSTRAP_DATA'
const API_URL = new InjectionToken<string>('API_URL')

describe('Injector basics', () => {
    it('creates providedIn root services lazily as singletons with constructor injection', () => {
        const injector = Injector.create([])
        const a = injector.get(ConfigService)
        const b = injector.get(ConfigService)
        expect(a).toBe(b)
        expect(a).toBeInstanceOf(ConfigService)
        expect(a.log).toBeInstanceOf(LogService)
        expect(a.log).toBe(injector.get(LogService))
    })

    it('supports useValue, useFactory with deps, useClass and useExisting', () => {
        const injector = Injector.create({
            providers: [
                { provide: API_URL, useValue: 'https://x' },
                { provide: 'greeting', useFactory: (url: string, log: LogService) => `${url}:${log.constructor.name}`, deps: [API_URL, LogService] },
                { provide: ConfigProvider, useClass: CoreConfig },
                { provide: 'alias', useExisting: ConfigProvider },
            ],
        })
        expect(injector.get(API_URL)).toBe('https://x')
        expect(injector.get('greeting')).toBe('https://x:LogService')
        expect(injector.get(ConfigProvider).name).toBe('core')
        expect(injector.get('alias')).toBe(injector.get(ConfigProvider))
    })

    it('accepts string tokens like BOOTSTRAP_DATA', () => {
        const injector = Injector.create([{ provide: BOOTSTRAP_DATA, useValue: { windowID: 1 } }])
        expect(injector.get<any>(BOOTSTRAP_DATA).windowID).toBe(1)
    })

    it('provides itself under the Injector token', () => {
        const injector = Injector.create([])
        expect(injector.get(Injector)).toBe(injector)

        @Injectable({ providedIn: 'root' })
        class NeedsInjector {
            constructor (public injector: Injector) { }
        }
        expect(injector.get(NeedsInjector).injector).toBe(injector)
    })

    it('throws NoProviderError with the resolution path', () => {
        @Injectable()
        class NotProvided { }

        @Injectable({ providedIn: 'root' })
        class Consumer {
            constructor (public x: NotProvided) { }
        }

        const injector = Injector.create([])
        expect(() => injector.get(NotProvided)).toThrow(NoProviderError)
        expect(() => injector.get(Consumer)).toThrow(/Consumer -> NotProvided/)
    })

    it('returns notFoundValue or null for optional lookups', () => {
        const injector = Injector.create([])
        expect(injector.get(API_URL, 'fallback')).toBe('fallback')
        expect(injector.get(API_URL, null)).toBeNull()
        expect(injector.get(API_URL, undefined, InjectFlags.Optional)).toBeNull()
        expect(injector.get(API_URL, undefined, { optional: true })).toBeNull()
    })

    it('last non-multi provider wins', () => {
        const injector = Injector.create([
            { provide: API_URL, useValue: 'a' },
            { provide: API_URL, useValue: 'b' },
        ])
        expect(injector.get(API_URL)).toBe('b')
    })

    it('flattens nested provider arrays and bare classes', () => {
        @Injectable()
        class Plain { }
        const injector = Injector.create([[Plain, [{ provide: API_URL, useValue: 'x' }]]])
        expect(injector.get(Plain)).toBeInstanceOf(Plain)
        expect(injector.get(API_URL)).toBe('x')
    })

    it('InjectionToken with providedIn root and a factory', () => {
        const TOKEN = new InjectionToken<{ n: number }>('auto', { providedIn: 'root', factory: () => ({ n: inject(LogService).created }) })
        const injector = Injector.create([])
        expect(injector.get(TOKEN).n).toBe(injector.get(LogService).created)
        expect(injector.get(TOKEN)).toBe(injector.get(TOKEN))
    })

    it('Injectable({ providedIn, useFactory/useClass }) variants', () => {
        abstract class Clock { abstract now (): number }
        @Injectable({ providedIn: 'root', useFactory: () => ({ now: () => 42 }) })
        abstract class FactoryClock extends Clock { }

        class RealClock extends Clock { now () { return 1 } }
        @Injectable({ providedIn: 'root', useClass: RealClock })
        abstract class ClassClock extends Clock { }

        const injector = Injector.create([])
        expect(injector.get(FactoryClock).now()).toBe(42)
        expect(injector.get(ClassClock)).toBeInstanceOf(RealClock)
    })
})

describe('multi providers', () => {
    it('collects multi providers into an array in registration order', () => {
        const injector = Injector.create([
            { provide: ConfigProvider, useClass: CoreConfig, multi: true },
            { provide: ConfigProvider, useClass: SSHConfig, multi: true },
            { provide: ConfigProvider, useValue: { name: 'value' }, multi: true },
        ])
        const all = injector.get<ConfigProvider[]>(ConfigProvider as any)
        expect(all.map(x => x.name)).toEqual(['core', 'ssh', 'value'])
        expect(injector.getAll(ConfigProvider)).toBe(all)
        expect((all[1] as SSHConfig).config).toBe(injector.get(ConfigService))
    })

    it('getAll wraps single providers and returns [] for unknown tokens', () => {
        const injector = Injector.create([{ provide: API_URL, useValue: 'x' }])
        expect(injector.getAll(API_URL)).toEqual(['x'])
        expect(injector.getAll(new InjectionToken('none'))).toEqual([])
    })

    it('useExisting in a multi provider shares the singleton', () => {
        @Injectable({ providedIn: 'root' })
        class CommandProviderImpl { }
        const COMMANDS = new InjectionToken<unknown[]>('COMMANDS')
        const injector = Injector.create([{ provide: COMMANDS, useExisting: CommandProviderImpl, multi: true }])
        expect(injector.getAll(COMMANDS)[0]).toBe(injector.get(CommandProviderImpl))
    })

    it('rejects mixing multi and non-multi providers', () => {
        expect(() => Injector.create([
            { provide: API_URL, useValue: 'a' },
            { provide: API_URL, useValue: 'b', multi: true },
        ])).toThrow(/mix multi/)
    })

    it('child multi providers replace the parent ones (Angular semantics)', () => {
        const parent = Injector.create([{ provide: API_URL, useValue: 'p', multi: true }])
        const child = parent.createChild([{ provide: API_URL, useValue: 'c', multi: true }])
        expect(child.getAll(API_URL)).toEqual(['c'])
        expect(parent.getAll(API_URL)).toEqual(['p'])
        expect(parent.createChild().getAll(API_URL)).toEqual(['p'])
    })
})

describe('parameter decorators', () => {
    it('@Inject(token) and @Optional()', () => {
        @Injectable({ providedIn: 'root' })
        class Service {
            constructor (
                @Inject(API_URL) public url: string,
                @Inject(BOOTSTRAP_DATA) @Optional() public data: any,
                @Optional() public missing: CoreConfig,
            ) { }
        }
        const injector = Injector.create([{ provide: API_URL, useValue: 'u' }])
        const s = injector.get(Service)
        expect(s.url).toBe('u')
        expect(s.data).toBeNull()
        expect(s.missing).toBeNull()
    })

    it('@Self() and @SkipSelf()', () => {
        @Injectable()
        class TreeNode {
            constructor (@Optional() @SkipSelf() public parentNode: TreeNode) { }
        }
        @Injectable()
        class SelfOnly {
            constructor (@Optional() @Self() public url: string | null) { }
        }
        Inject(API_URL)(SelfOnly, undefined, 0)

        const root = Injector.create([TreeNode, { provide: API_URL, useValue: 'root-url' }])
        const child = root.createChild([TreeNode, SelfOnly])
        expect(child.get(TreeNode).parentNode).toBe(root.get(TreeNode))
        expect(root.get(TreeNode).parentNode).toBeNull()
        expect(child.get(SelfOnly).url).toBeNull()
    })

    it('deps arrays with new Optional() / new Inject() / InjectFlags', () => {
        const injector = Injector.create([
            { provide: API_URL, useValue: 'u' },
            {
                provide: 'combo',
                useFactory: (a: string, b: unknown, c: unknown) => [a, b, c],
                deps: [[new Inject(API_URL)], [new Optional(), 'missing'], [InjectFlags.Optional, 'missing2']],
            },
        ])
        expect(injector.get('combo')).toEqual(['u', null, null])
    })

    it('explicit deps on useClass override metadata', () => {
        class NoMeta {
            constructor (public url: string) { }
        }
        const injector = Injector.create([
            { provide: API_URL, useValue: 'u' },
            { provide: NoMeta, useClass: NoMeta, deps: [API_URL] },
        ])
        expect(injector.get(NoMeta).url).toBe('u')
    })

    it('Injectable({ deps }) for code compiled without decorator metadata', () => {
        @Injectable({ providedIn: 'root', deps: [LogService] })
        class Manual {
            constructor (public log: any) { }
        }
        expect(Injector.create([]).get(Manual).log).toBeInstanceOf(LogService)
    })

    it('fails clearly for interface-typed parameters without @Inject', () => {
        interface Something { x: number }
        @Injectable({ providedIn: 'root' })
        class Bad {
            constructor (public s: Something) { }
        }
        expect(() => Injector.create([]).get(Bad)).toThrow(/parameter #0 of Bad/)
    })

    it('forwardRef', () => {
        @Injectable({ providedIn: 'root' })
        class A {
            constructor (@Inject(forwardRef(() => B)) public b: any) { }
        }
        @Injectable({ providedIn: 'root' })
        class B { }
        expect(Injector.create([]).get(A).b).toBeInstanceOf(B)
    })
})

describe('inheritance', () => {
    it('subclasses without their own constructor inherit the parent parameters', () => {
        @Injectable()
        class Base {
            constructor (public log: LogService) { }
        }
        @Injectable({ providedIn: 'root' })
        class Derived extends Base {
            extra = 1
        }
        const d = Injector.create([]).get(Derived)
        expect(d.log).toBeInstanceOf(LogService)
        expect(d.extra).toBe(1)
    })

    it('subclasses with their own constructor use their own parameters', () => {
        @Injectable()
        class Base {
            constructor (public log?: LogService) { }
        }
        @Injectable({ providedIn: 'root' })
        class Derived extends Base {
            constructor (public config: ConfigService) { super() }
        }
        const d = Injector.create([]).get(Derived)
        expect(d.config).toBeInstanceOf(ConfigService)
        expect(d.log).toBeUndefined()
    })

    it('abstract class tokens (existing API classes) keep working', () => {
        const injector = Injector.create([{ provide: ConfigProvider, useClass: SSHConfig }])
        expect(injector.get(ConfigProvider)).toBeInstanceOf(SSHConfig)
    })
})

describe('inject() and injection contexts', () => {
    it('works in field initializers and constructors', () => {
        @Injectable({ providedIn: 'root' })
        class Zmodem {
            private log = inject(LogService)
            config: ConfigService
            constructor () {
                this.config = inject(ConfigService)
            }
            get logRef () { return this.log }
        }
        const injector = Injector.create([])
        const z = injector.get(Zmodem)
        expect(z.logRef).toBe(injector.get(LogService))
        expect(z.config).toBe(injector.get(ConfigService))
    })

    it('throws outside an injection context', () => {
        expect(getCurrentInjector()).toBeNull()
        expect(() => inject(LogService)).toThrow(/injection context/)
    })

    it('runInInjectionContext and optional inject', () => {
        const injector = Injector.create([])
        runInInjectionContext(injector, () => {
            expect(inject(LogService)).toBe(injector.get(LogService))
            expect(inject(API_URL, { optional: true })).toBeNull()
        })
    })

    it('factories run in the injector holding the provider', () => {
        const parent = Injector.create([{ provide: 'p', useFactory: () => inject(Injector) }])
        const child = parent.createChild()
        expect(child.get('p')).toBe(parent)
    })
})

describe('hierarchy and lifecycle', () => {
    it('child injectors override and fall back to the parent', () => {
        const parent = Injector.create([{ provide: API_URL, useValue: 'parent' }])
        const child = parent.createChild([{ provide: API_URL, useValue: 'child' }])
        const grandChild = child.createChild()
        expect(child.get(API_URL)).toBe('child')
        expect(grandChild.get(API_URL)).toBe('child')
        expect(parent.get(API_URL)).toBe('parent')
        expect(child.get(API_URL, undefined, { skipSelf: true })).toBe('parent')
        expect(grandChild.get(API_URL, null, { self: true })).toBeNull()
    })

    it('providedIn root services live in the root even when first requested from a child', () => {
        const root = Injector.create([])
        const child = root.createChild()
        const fromChild = child.get(ConfigService)
        expect(root.get(ConfigService)).toBe(fromChild)
    })

    it('instances provided in a child are per-child', () => {
        @Injectable()
        class TabState { }
        const root = Injector.create([])
        const a = root.createChild([TabState])
        const b = root.createChild([TabState])
        expect(a.get(TabState)).not.toBe(b.get(TabState))
        expect(() => root.get(TabState)).toThrow(NoProviderError)
    })

    it('detects cycles', () => {
        @Injectable({ providedIn: 'root' })
        class A { constructor (@Inject(forwardRef(() => B)) public b: any) { } }
        @Injectable({ providedIn: 'root' })
        class B { constructor (public a: A) { } }
        expect(() => Injector.create([]).get(A)).toThrow(CyclicDependencyError)
        expect(() => Injector.create([]).get(A)).toThrow(/A -> B -> A/)
    })

    it('a failed construction can be retried', () => {
        let fail = true
        @Injectable({ providedIn: 'root' })
        class Flaky {
            constructor () {
                if (fail) {
                    throw new Error('boom')
                }
            }
        }
        const injector = Injector.create([])
        expect(() => injector.get(Flaky)).toThrow('boom')
        fail = false
        expect(injector.get(Flaky)).toBeInstanceOf(Flaky)
    })

    it('destroy() calls ngOnDestroy/onDestroy in reverse order and destroys children', () => {
        const calls: string[] = []
        @Injectable()
        class First { ngOnDestroy () { calls.push('first') } }
        @Injectable()
        class Second {
            constructor (public first: First) { }
            onDestroy () { calls.push('second') }
        }
        @Injectable()
        class ChildService { ngOnDestroy () { calls.push('child') } }

        const root = Injector.create([First, Second])
        const child = root.createChild([ChildService])
        child.get(ChildService)
        root.get(Second)
        root.onDestroy(() => calls.push('callback'))
        root.destroy()
        expect(calls).toEqual(['child', 'second', 'first', 'callback'])
        expect(child.isDestroyed).toBe(true)
        expect(() => root.get(First)).toThrow(/destroyed/)
    })

    it('provide() adds providers until a token is instantiated', () => {
        const injector = Injector.create([{ provide: API_URL, useValue: 'a' }])
        injector.provide({ provide: API_URL, useValue: 'b' })
        expect(injector.get(API_URL)).toBe('b')
        expect(() => injector.provide({ provide: API_URL, useValue: 'c' })).toThrow(/already been instantiated/)
    })

    it('has() and isMulti()', () => {
        const injector = Injector.create([{ provide: API_URL, useValue: 'a', multi: true }])
        expect(injector.has(API_URL)).toBe(true)
        expect(injector.has(LogService)).toBe(true)
        expect(injector.has('nope')).toBe(false)
        expect(injector.isMulti(API_URL)).toBe(true)
        expect(injector.createChild().has(API_URL, { self: true })).toBe(false)
    })

    it('instantiate() constructs without registering', () => {
        const injector = Injector.create([])
        const a = injector.instantiate(ConfigService)
        expect(a).not.toBe(injector.get(ConfigService))
        expect(a.log).toBe(injector.get(LogService))
    })
})

describe('plugins', () => {
    const corePlugin = definePlugin({
        id: 'tabby-core',
        providers: [{ provide: ConfigProvider, useClass: CoreConfig, multi: true }],
    })

    it('definePlugin marks and freezes the definition', () => {
        expect(isPluginDefinition(corePlugin)).toBe(true)
        expect(isPluginDefinition({ id: 'x' })).toBe(false)
        expect(Object.isFrozen(corePlugin)).toBe(true)
        expect(() => definePlugin({ id: '' })).toThrow()
    })

    it('flattens imports first, once', () => {
        const ssh = definePlugin({ id: 'tabby-ssh', imports: [corePlugin] })
        const settings = definePlugin({ id: 'tabby-settings', imports: [corePlugin] })
        expect(flattenPlugins([ssh, settings, corePlugin]).map(x => x.id)).toEqual(['tabby-core', 'tabby-ssh', 'tabby-settings'])
    })

    it('detects import cycles', () => {
        const a: any = { id: 'a', imports: [] }
        const b: any = { id: 'b', imports: [a] }
        a.imports.push(b)
        expect(() => flattenPlugins([a])).toThrow(/cycle/)
    })

    it('bootstraps a root injector from plugins, with registry and hooks', async () => {
        const order: string[] = []
        const ssh = definePlugin({
            id: 'tabby-ssh',
            imports: [corePlugin],
            providers: [{ provide: ConfigProvider, useClass: SSHConfig, multi: true }],
            bootstrap: injector => {
                order.push('ssh')
                expect(inject(Injector)).toBe(injector)
            },
        })
        const late = definePlugin({
            id: 'late',
            bootstrap: async () => {
                await Promise.resolve()
                order.push('late')
            },
        })
        const { injector, plugins } = await bootstrapPlugins([ssh, late], {
            providers: [{ provide: BOOTSTRAP_DATA, useValue: { ok: true } }],
        })
        expect(plugins.map(x => x.id)).toEqual(['tabby-core', 'tabby-ssh', 'late'])
        expect(order).toEqual(['ssh', 'late'])
        expect(injector.getAll(ConfigProvider).map(x => x.name)).toEqual(['core', 'ssh'])
        expect(injector.get(PLUGINS)).toBe(plugins)
        expect(injector.get<any>(BOOTSTRAP_DATA).ok).toBe(true)

        const registry = injector.get(PluginRegistry)
        const [core, sshConfig] = injector.getAll(ConfigProvider)
        expect(registry.pluginOf(core)).toBe('tabby-core')
        expect(registry.pluginOf(sshConfig)).toBe('tabby-ssh')
        expect(registry.pluginOf(SSHConfig)).toBe('tabby-ssh')
        expect(registry.pluginOf(LogService)).toBeUndefined()
    })

    it('wraps bootstrap failures with the plugin id', async () => {
        const broken = definePlugin({ id: 'broken', bootstrap: () => { throw new Error('nope') } })
        await expect(bootstrapPlugins([broken])).rejects.toThrow(/broken failed to bootstrap: nope/)
    })

    it('warns about duplicate ids with different definitions', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => null)
        flattenPlugins([definePlugin({ id: 'dup' }), definePlugin({ id: 'dup' })])
        expect(warn).toHaveBeenCalled()
        warn.mockRestore()
    })
})
