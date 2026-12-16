import { describe, expect, it } from 'vitest'
import { SplitContainer, SplitOrientation, findSpannerSegment, isolateSpannerSegment, moveSpanner, swapPanes } from './splitContainer'
import type { BaseTabComponent } from './baseTab.component'

type Node = string | [SplitOrientation, number[], Node[]]

const pane = (name: string) => ({ name }) as unknown as BaseTabComponent

function build (node: Node, panes = new Map<string, BaseTabComponent>()): BaseTabComponent|SplitContainer {
    if (typeof node === 'string') {
        if (!panes.has(node)) {
            panes.set(node, pane(node))
        }
        return panes.get(node)!
    }
    const c = new SplitContainer()
    c.orientation = node[0]
    c.ratios = [...node[1]]
    c.children = node[2].map(x => build(x, panes))
    return c
}

function shape (node: BaseTabComponent|SplitContainer): Node {
    if (node instanceof SplitContainer) {
        return [node.orientation, node.ratios.map(r => Math.round(r * 1000) / 1000), node.children.map(shape)]
    }
    return (node as any).name
}

/** Absolute rectangles of every pane, rounded */
function rects (root: SplitContainer): Record<string, number[]> {
    const out: Record<string, number[]> = {}
    const walk = (node: BaseTabComponent|SplitContainer, x: number, y: number, w: number, h: number) => {
        if (!(node instanceof SplitContainer)) {
            out[(node as any).name] = [x, y, w, h].map(v => Math.round(v * 1000) / 1000)
            return
        }
        let offset = 0
        node.children.forEach((child, i) => {
            const size = node.ratios[i]
            if (node.orientation === 'h') {
                walk(child, x + offset * w, y, size * w, h)
            } else {
                walk(child, x, y + offset * h, w, size * h)
            }
            offset += size
        })
    }
    walk(root, 0, 0, 1, 1)
    return out
}

const grid = (): SplitContainer => build(['h', [0.5, 0.5], [['v', [0.5, 0.5], ['A', 'C']], ['v', [0.5, 0.5], ['B', 'D']]]]) as SplitContainer

describe('split spanner segments', () => {
    it('finds the segment of a grid line next to the pointer', () => {
        const root = grid()
        expect(findSpannerSegment(root, 1, 0.2)).toEqual({ start: 0, end: 0.5 })
        expect(findSpannerSegment(root, 1, 0.7)).toEqual({ start: 0.5, end: 1 })
    })

    it('has no segment where a pane spans the whole line', () => {
        const root = build(['h', [0.5, 0.5], ['A', ['v', [0.5, 0.5], ['B', 'D']]]]) as SplitContainer
        expect(findSpannerSegment(root, 1, 0.2)).toBeNull()
        expect(isolateSpannerSegment(root, 1, 0.2)).toBeNull()
        expect(shape(root)).toEqual(['h', [0.5, 0.5], ['A', ['v', [0.5, 0.5], ['B', 'D']]]])
    })

    it('has no segment where the splits on both sides are not aligned', () => {
        const root = build(['h', [0.5, 0.5], [['v', [0.4, 0.6], ['A', 'C']], ['v', [0.5, 0.5], ['B', 'D']]]]) as SplitContainer
        expect(findSpannerSegment(root, 1, 0.2)).toBeNull()
    })

    it('turns a 2x2 grid into rows so one segment moves alone', () => {
        const root = grid()
        const before = rects(root)
        const spanner = isolateSpannerSegment(root, 1, 0.2)!
        root.normalize()
        expect(shape(root)).toEqual(['v', [0.5, 0.5], [['h', [0.5, 0.5], ['A', 'B']], ['h', [0.5, 0.5], ['C', 'D']]]])
        expect(rects(root)).toEqual(before)
        expect(shape(spanner.container)).toEqual(['h', [0.5, 0.5], ['A', 'B']])
        expect(spanner.index).toBe(1)

        spanner.container.ratios = [0.3, 0.7]
        const after = rects(root)
        expect(after.A).toEqual([0, 0, 0.3, 0.5])
        expect(after.B).toEqual([0.3, 0, 0.7, 0.5])
        expect(after.C).toEqual(before.C)
        expect(after.D).toEqual(before.D)
    })

    it('turns rows back into columns for the other line', () => {
        const root = build(['v', [0.5, 0.5], [['h', [0.5, 0.5], ['A', 'B']], ['h', [0.5, 0.5], ['C', 'D']]]]) as SplitContainer
        const spanner = isolateSpannerSegment(root, 1, 0.8)!
        root.normalize()
        expect(shape(root)).toEqual(['h', [0.5, 0.5], [['v', [0.5, 0.5], ['A', 'C']], ['v', [0.5, 0.5], ['B', 'D']]]])
        expect(shape(spanner.container)).toEqual(['v', [0.5, 0.5], ['B', 'D']])
    })

    it('leaves the other children of the container alone', () => {
        const root = build(['h', [0.2, 0.4, 0.4], ['X', ['v', [0.5, 0.5], ['A', 'C']], ['v', [0.5, 0.5], ['B', 'D']]]]) as SplitContainer
        const before = rects(root)
        const spanner = isolateSpannerSegment(root, 2, 0.9)!
        root.normalize()
        expect(shape(root)).toEqual(['h', [0.2, 0.8], ['X', ['v', [0.5, 0.5], [['h', [0.5, 0.5], ['A', 'B']], ['h', [0.5, 0.5], ['C', 'D']]]]]])
        expect(rects(root)).toEqual(before)
        expect(shape(spanner.container)).toEqual(['h', [0.5, 0.5], ['C', 'D']])
    })

    it('groups several panes between shared cuts and keeps them in place', () => {
        // Left column has three panes, right has two; they only line up at the middle
        const root = build(['h', [0.6, 0.4], [
            ['v', [0.25, 0.25, 0.5], ['A', 'B', ['h', [0.5, 0.5], ['C', 'D']]]],
            ['v', [0.5, 0.5], ['E', 'F']],
        ]]) as SplitContainer
        const before = rects(root)
        const spanner = isolateSpannerSegment(root, 1, 0.75)!
        root.normalize()
        expect(rects(root)).toEqual(before)
        // The bottom row's left side is an h container, flattened into the row
        expect(shape(spanner.container)).toEqual(['h', [0.3, 0.3, 0.4], ['C', 'D', 'F']])
        expect(spanner.index).toBe(2)
        expect(shape(root)).toEqual(['v', [0.5, 0.5], [
            ['h', [0.6, 0.4], [['v', [0.5, 0.5], ['A', 'B']], 'E']],
            ['h', [0.3, 0.3, 0.4], ['C', 'D', 'F']],
        ]])
    })

    it('keeps a nested container in its parent when it takes the stack\'s place', () => {
        const inner = grid()
        const root = new SplitContainer()
        root.orientation = 'v'
        root.children = [pane('top'), inner]
        root.ratios = [0.5, 0.5]
        isolateSpannerSegment(inner, 1, 0.2)
        expect(root.children[1]).toBe(inner)
        root.normalize()
        // Same orientation as the parent now, so it is merged into it
        expect(shape(root)).toEqual(['v', [0.5, 0.25, 0.25], ['top', ['h', [0.5, 0.5], ['A', 'B']], ['h', [0.5, 0.5], ['C', 'D']]]])
    })
})

describe('split spanner drag', () => {
    // 1000px tab, so 1px is 0.1% of it
    const px = (n: number) => n / 10

    function placed (c: SplitContainer, x: number, y: number, w: number, h: number) {
        Object.assign(c, { x, y, w, h })
        return c
    }

    it('moves a nested spanner as far as the mouse', () => {
        const root = build(['h', [0.5, 0.5], ['A', ['h', [0.5, 0.5], ['B', 'C']]]]) as SplitContainer
        const inner = placed(root.children[1] as SplitContainer, 50, 0, 50, 100)
        const before = inner.x + inner.w * inner.getOffsetRatio(1)
        moveSpanner({ container: inner, index: 1 }, px(100))
        expect(inner.x + inner.w * inner.getOffsetRatio(1) - before).toBeCloseTo(px(100))
    })

    it('measures a vertical nested spanner against the container height', () => {
        const root = build(['v', [0.25, 0.75], ['A', ['v', [0.5, 0.5], ['B', 'C']]]]) as SplitContainer
        const inner = placed(root.children[1] as SplitContainer, 0, 25, 100, 75)
        moveSpanner({ container: inner, index: 1 }, px(-150))
        expect(inner.ratios[0]).toBeCloseTo(0.3)
    })

    it('keeps a top-level spanner moving with the mouse', () => {
        const root = placed(build(['h', [0.5, 0.5], ['A', 'B']]) as SplitContainer, 0, 0, 100, 100)
        moveSpanner({ container: root, index: 1 }, px(200))
        expect(root.ratios[0]).toBeCloseTo(0.7)
        expect(root.ratios[1]).toBeCloseTo(0.3)
    })

    it('keeps both panes at a tenth of their container', () => {
        const root = build(['h', [0.5, 0.5], ['A', ['h', [0.5, 0.5], ['B', 'C']]]]) as SplitContainer
        const inner = placed(root.children[1] as SplitContainer, 50, 0, 50, 100)
        expect(moveSpanner({ container: inner, index: 1 }, px(400))).toBeCloseTo(0.4)
        expect(inner.ratios[0]).toBeCloseTo(0.9)
        expect(inner.ratios[1]).toBeCloseTo(0.1)
    })
})

describe('split layout recovery', () => {
    const recoverer = (lost: string[] = []) => async (token: any) => lost.includes(token.name) ? null : pane(token.name)
    const tabRecovery = {
        getFullRecoveryToken: async (tab: any) => ({ type: 'test', name: tab.name }),
        decorateToken: (_tab: any, token: any) => token,
    }

    it('loads a layout saved before segments could be isolated', async () => {
        const saved = {
            type: 'app:split-tab',
            orientation: 'h',
            ratios: [0.3, 0.7],
            children: [
                { type: 'app:split-tab', orientation: 'v', ratios: [0.5, 0.5], children: [{ type: 'test', name: 'A' }, { type: 'test', name: 'C' }] },
                { type: 'app:split-tab', orientation: 'v', ratios: [0.5, 0.5], children: [{ type: 'test', name: 'B' }, { type: 'test', name: 'D' }] },
            ],
        }
        const root = await SplitContainer.deserialize(saved, recoverer())
        expect(shape(root)).toEqual(['h', [0.3, 0.7], [['v', [0.5, 0.5], ['A', 'C']], ['v', [0.5, 0.5], ['B', 'D']]]])
    })

    it('round-trips a layout with an isolated segment', async () => {
        const root = grid()
        const spanner = isolateSpannerSegment(root, 1, 0.2)!
        spanner.container.ratios = [0.3, 0.7]
        root.normalize()
        const saved = JSON.parse(JSON.stringify(await root.serialize(tabRecovery)))
        const recovered = await SplitContainer.deserialize(saved, recoverer())
        expect(shape(recovered)).toEqual(shape(root))
        expect(rects(recovered)).toEqual(rects(root))
    })

    it('drops a pane that fails to recover together with its ratio', async () => {
        const root = build(['h', [0.2, 0.3, 0.5], ['A', 'B', 'C']]) as SplitContainer
        const saved = JSON.parse(JSON.stringify(await root.serialize(tabRecovery)))
        const recovered = await SplitContainer.deserialize(saved, recoverer(['B']))
        expect(shape(recovered)).toEqual(['h', [0.286, 0.714], ['A', 'C']])
    })
})

describe('swapPanes', () => {
    it('swaps panes across containers, each taking the other\'s size', () => {
        const panes = new Map<string, BaseTabComponent>()
        const root = build(['h', [0.3, 0.7], [['v', [0.4, 0.6], ['A', 'C']], 'B']], panes) as SplitContainer
        expect(swapPanes(root, panes.get('A')!, panes.get('B')!)).toBe(true)
        expect(shape(root)).toEqual(['h', [0.3, 0.7], [['v', [0.4, 0.6], ['B', 'C']], 'A']])
    })

    it('swaps siblings', () => {
        const panes = new Map<string, BaseTabComponent>()
        const root = build(['v', [0.5, 0.5], ['A', 'B']], panes) as SplitContainer
        expect(swapPanes(root, panes.get('B')!, panes.get('A')!)).toBe(true)
        expect(shape(root)).toEqual(['v', [0.5, 0.5], ['B', 'A']])
    })

    it('changes nothing for the same pane or one from elsewhere', () => {
        const panes = new Map<string, BaseTabComponent>()
        const root = build(['h', [0.5, 0.5], ['A', 'B']], panes) as SplitContainer
        expect(swapPanes(root, panes.get('A')!, panes.get('A')!)).toBe(false)
        expect(swapPanes(root, panes.get('A')!, pane('X'))).toBe(false)
        expect(swapPanes(root, pane('X'), panes.get('A')!)).toBe(false)
        expect(shape(root)).toEqual(['h', [0.5, 0.5], ['A', 'B']])
    })
})
