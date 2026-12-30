import type { BaseTabComponent, GetRecoveryTokenOptions } from './baseTab.component'
import type { RecoveryToken } from '../api/tabRecovery'
import type { TabTransfer } from '../api/tabTransfer'
import type { TabRecoveryService } from '../services/tabRecovery.service'

/** `h` places children side by side, `v` stacks them. */
export type SplitOrientation = 'v' | 'h'

/**
 * Describes a horizontal or vertical split row or column
 */
export class SplitContainer {
    orientation: SplitOrientation = 'h'

    /**
     * Children could be tabs or other containers
     */
    children: (BaseTabComponent | SplitContainer)[] = []

    /**
     * Relative sizes of children, between 0 and 1. Total sum is 1
     */
    ratios: number[] = []

    x: number
    y: number
    w: number
    h: number

    /**
     * @returns Flat list of all tabs inside this container
     */
    getAllTabs (): BaseTabComponent[] {
        let r: BaseTabComponent[] = []
        for (const child of this.children) {
            if (child instanceof SplitContainer) {
                r = r.concat(child.getAllTabs())
            } else {
                r.push(child)
            }
        }
        return r
    }

    /**
     * Remove unnecessarily nested child containers and renormalizes {@link ratios}
     */
    normalize (): void {
        for (let i = 0; i < this.children.length; i++) {
            const child = this.children[i]

            if (child instanceof SplitContainer) {
                child.normalize()

                if (child.children.length === 0) {
                    this.children.splice(i, 1)
                    this.ratios.splice(i, 1)
                    i--
                    continue
                } else if (child.children.length === 1) {
                    this.children[i] = child.children[0]
                } else if (child.orientation === this.orientation) {
                    const ratio = this.ratios[i]
                    this.children.splice(i, 1)
                    this.ratios.splice(i, 1)
                    for (let j = 0; j < child.children.length; j++) {
                        this.children.splice(i, 0, child.children[j])
                        this.ratios.splice(i, 0, child.ratios[j] * ratio)
                        i++
                    }
                }
            }
        }

        let s = 0
        for (const x of this.ratios) {
            s += x
        }
        this.ratios = this.ratios.map(x => x / s)
    }

    /**
     * Makes all tabs have the same size
     */
    equalize (): void {
        for (const child of this.children) {
            if (child instanceof SplitContainer) {
                child.equalize()
            }
        }
        this.ratios.fill(1 / this.ratios.length)
    }

    /**
     * Gets the left/top side offset for the given element index (between 0 and 1)
     */
    getOffsetRatio (index: number): number {
        let s = 0
        for (let i = 0; i < index; i++) {
            s += this.ratios[i]
        }
        return s
    }

    /** `transfers`: the panes' transfer tokens stand in for their recovery tokens */
    async serialize (
        tabsRecovery: Pick<TabRecoveryService, 'getFullRecoveryToken'|'decorateToken'>,
        options?: GetRecoveryTokenOptions,
        transfers?: Map<BaseTabComponent, TabTransfer>,
    ): Promise<RecoveryToken> {
        const children: any[] = []
        for (const child of this.children) {
            if (child instanceof SplitContainer) {
                children.push(await child.serialize(tabsRecovery, options, transfers))
            } else {
                const transfer = transfers?.get(child)
                children.push(transfer
                    ? tabsRecovery.decorateToken(child, transfer.token)
                    : await tabsRecovery.getFullRecoveryToken(child, options))
            }
        }
        return {
            type: 'app:split-tab',
            ratios: this.ratios,
            orientation: this.orientation,
            children,
        }
    }

    /**
     * Rebuilds a container from {@link serialize} output; children that `recoverTab` can't restore are dropped with their ratio
     */
    static async deserialize (
        state: any,
        recoverTab: (token: RecoveryToken) => Promise<BaseTabComponent|null>,
        into = new SplitContainer(),
    ): Promise<SplitContainer> {
        into.orientation = state.orientation === 'v' ? 'v' : 'h'
        into.children = []
        into.ratios = []
        const states: any[] = Array.isArray(state.children) ? state.children : []
        for (let i = 0; i < states.length; i++) {
            const childState = states[i]
            if (!childState) {
                continue
            }
            const child = childState.type === 'app:split-tab'
                ? await SplitContainer.deserialize(childState, recoverTab)
                : await recoverTab(childState)
            if (!child) {
                continue
            }
            const ratio = state.ratios?.[i]
            into.children.push(child)
            into.ratios.push(typeof ratio === 'number' && ratio > 0 ? ratio : 1 / states.length)
        }
        into.normalize()
        return into
    }
}

function findParent (root: SplitContainer, tab: BaseTabComponent): SplitContainer|null {
    for (const child of root.children) {
        if (child === tab) {
            return root
        }
        if (child instanceof SplitContainer) {
            const parent = findParent(child, tab)
            if (parent) {
                return parent
            }
        }
    }
    return null
}

/**
 * Swaps the places of two panes under `root`, each taking the other's size.
 * Returns false, changing nothing, unless both are there and differ.
 */
export function swapPanes (root: SplitContainer, a: BaseTabComponent, b: BaseTabComponent): boolean {
    const parentA = a !== b ? findParent(root, a) : null
    const parentB = parentA && findParent(root, b)
    if (!parentA || !parentB) {
        return false
    }
    const indexA = parentA.children.indexOf(a)
    const indexB = parentB.children.indexOf(b)
    parentA.children[indexA] = b
    parentB.children[indexB] = a
    return true
}

/** A spanner identified by its container and the index of the child after it */
export interface SplitSpannerRef {
    container: SplitContainer
    index: number
}

/** Smallest share of its container a pane keeps while a spanner is dragged */
const MIN_RATIO = 0.1

/**
 * Moves a spanner by `delta`, in percent of the whole tab along the
 * container's axis (as its x/y/w/h are), keeping both panes at least
 * {@link MIN_RATIO} of the container. Returns the ratio change applied.
 */
export function moveSpanner (spanner: SplitSpannerRef, delta: number): number {
    const { container, index } = spanner
    let diff = delta / (container.orientation === 'h' ? container.w : container.h)
    diff = Math.max(diff, -container.ratios[index - 1] + MIN_RATIO)
    diff = Math.min(diff, container.ratios[index] - MIN_RATIO)
    container.ratios[index - 1] += diff
    container.ratios[index] -= diff
    return diff
}

// Ratios drift by float error only, a user's drag is never this precise
const CUT_EPSILON = 1e-3

function cutsOf (node: BaseTabComponent|SplitContainer, along: SplitOrientation): number[] {
    if (!(node instanceof SplitContainer) || node.orientation !== along) {
        return []
    }
    return node.ratios.slice(1).map((_, i) => node.getOffsetRatio(i + 1))
}

/**
 * Boundaries, as fractions of the spanner's length, where the panes on both
 * sides of it are split at the same place: the spanner can be cut there.
 */
function segmentBounds (container: SplitContainer, index: number): number[] {
    const along: SplitOrientation = container.orientation === 'h' ? 'v' : 'h'
    const left = cutsOf(container.children[index - 1], along)
    const right = cutsOf(container.children[index], along)
    const common = left.filter(a => right.some(b => Math.abs(a - b) < CUT_EPSILON))
    return [0, ...common, 1]
}

function segmentAt (bounds: number[], at: number): number {
    for (let g = 0; g < bounds.length - 2; g++) {
        if (at < bounds[g + 1]) {
            return g
        }
    }
    return bounds.length - 2
}

/**
 * The part of a spanner that can move on its own around `at` (a fraction of
 * its length), or null when the whole spanner has to move.
 */
export function findSpannerSegment (container: SplitContainer, index: number, at: number): { start: number, end: number }|null {
    const bounds = segmentBounds(container, index)
    if (bounds.length < 3) {
        return null
    }
    const g = segmentAt(bounds, at)
    return { start: bounds[g], end: bounds[g + 1] }
}

function groupChildren (node: BaseTabComponent|SplitContainer, bounds: number[]): (BaseTabComponent|SplitContainer)[] {
    const container = node as SplitContainer
    const groups: (BaseTabComponent|SplitContainer)[] = []
    for (let g = 0; g < bounds.length - 1; g++) {
        const group = new SplitContainer()
        group.orientation = container.orientation
        container.children.forEach((child, i) => {
            const offset = container.getOffsetRatio(i)
            if (offset > bounds[g] - CUT_EPSILON && offset < bounds[g + 1] - CUT_EPSILON) {
                group.children.push(child)
                group.ratios.push(container.ratios[i])
            }
        })
        group.normalize()
        groups.push(group.children.length === 1 ? group.children[0] : group)
    }
    return groups
}

/**
 * Restructures the tree so the segment of a spanner around `at` (a fraction
 * of its length) gets a spanner of its own, keeping every pane where it is.
 * A 2x2 grid `h[v[A,C], v[B,D]]` dragged near A|B becomes
 * `v[h[A,B], h[C,D]]`. Returns the new spanner, or null if the spanner
 * can't be cut (the tree is then unchanged).
 */
export function isolateSpannerSegment (container: SplitContainer, index: number, at: number): SplitSpannerRef|null {
    const bounds = segmentBounds(container, index)
    if (bounds.length < 3) {
        return null
    }
    const left = container.children[index - 1]
    const right = container.children[index]
    const leftRatio = container.ratios[index - 1]
    const rightRatio = container.ratios[index]
    const leftGroups = groupChildren(left, bounds)
    const rightGroups = groupChildren(right, bounds)

    const stack = new SplitContainer()
    stack.orientation = (left as SplitContainer).orientation
    const rows = leftGroups.map((leftGroup, g) => {
        const row = new SplitContainer()
        row.orientation = container.orientation
        row.children = [leftGroup, rightGroups[g]]
        row.ratios = [leftRatio, rightRatio]
        stack.children.push(row)
        stack.ratios.push(bounds[g + 1] - bounds[g])
        return row
    })

    container.children.splice(index - 1, 2, stack)
    container.ratios.splice(index - 1, 2, leftRatio + rightRatio)
    if (container.children.length === 1) {
        // Take the stack's place so the parent keeps pointing at this container
        container.orientation = stack.orientation
        container.children = stack.children
        container.ratios = stack.ratios
    }

    const g = segmentAt(bounds, at)
    const row = rows[g]
    const rightGroup = rightGroups[g]
    // A row child in the row's own orientation is flattened into it
    const firstOfRight = rightGroup instanceof SplitContainer && rightGroup.orientation === row.orientation
        ? rightGroup.children[0]
        : rightGroup
    row.normalize()
    return { container: row, index: row.children.indexOf(firstOfRight) }
}
