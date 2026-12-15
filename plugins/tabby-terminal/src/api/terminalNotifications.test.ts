import { describe, expect, it, vi } from 'vitest'
import { ClosableNotifications } from './terminalNotifications'

class FakeNotification extends EventTarget {
    close = vi.fn(() => this.dispatchEvent(new Event('close')))
}

const fake = () => new FakeNotification() as unknown as Notification & FakeNotification

describe('ClosableNotifications', () => {
    it('closes a notification by ID', () => {
        const notifications = new ClosableNotifications()
        const shown = fake()
        notifications.add('a', shown)
        notifications.close('a')
        expect(shown.close).toHaveBeenCalledTimes(1)
        notifications.close('a')
        expect(shown.close).toHaveBeenCalledTimes(1)
    })

    it('keeps the newest of the same ID', () => {
        const notifications = new ClosableNotifications()
        const first = fake()
        const second = fake()
        notifications.add('a', first)
        notifications.add('a', second)
        first.dispatchEvent(new Event('close'))
        notifications.close('a')
        expect(second.close).toHaveBeenCalled()
    })

    it('forgets the oldest past 16', () => {
        const notifications = new ClosableNotifications()
        const all = Array.from({ length: 17 }, fake)
        all.forEach((shown, i) => notifications.add(String(i), shown))
        notifications.close('0')
        notifications.close('16')
        expect(all[0].close).not.toHaveBeenCalled()
        expect(all[16].close).toHaveBeenCalled()
    })
})
