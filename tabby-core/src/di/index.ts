/**
 * Dependency injection for the Solid port: Angular's DI shapes without Angular.
 * See CONTRACTS.md 3.3 and docs/migration/SOLID_PORTING.md.
 */
import './reflect'

export { InjectionToken, forwardRef, resolveForwardRef, stringifyToken } from './token'
export type { Type, AbstractType, ProviderToken, InjectionTokenOptions } from './token'
export {
    Injectable, Inject, Optional, Self, SkipSelf, Host, InjectFlags,
    getConstructorDependencies, getInjectableOptions, isInjectable,
} from './decorators'
export type { InjectableOptions, InjectOptions, Dependency } from './decorators'
export type {
    Provider, StaticProvider, ClassProvider, ValueProvider, FactoryProvider, ExistingProvider, ConstructorProvider,
} from './provider'
export {
    Injector, inject, runInInjectionContext, getCurrentInjector,
    NoProviderError, CyclicDependencyError, THROW_IF_NOT_FOUND,
} from './injector'
export type { InjectorCreateOptions } from './injector'
export {
    definePlugin, isPluginDefinition, flattenPlugins, bootstrapPlugins,
    PluginRegistry, PluginBootstrapError, PLUGINS,
} from './plugin'
export type { PluginDefinition, BootstrapPluginsOptions, BootstrappedApp } from './plugin'
export { InjectorProvider, useInjector, useService, useServices } from './solid'
export type { InjectorProviderProps } from './solid'

import { Injector } from './injector'
/** Angular name kept for ported code; there is only one kind of injector */
export const EnvironmentInjector = Injector
export type EnvironmentInjector = Injector
