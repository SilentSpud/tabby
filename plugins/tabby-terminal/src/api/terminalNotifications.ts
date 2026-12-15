/** Most OSC 99 notifications kept around so that the program can close them */
const MAX_CLOSABLE_NOTIFICATIONS = 16

/** Shown OSC 99 notifications by ID */
export class ClosableNotifications {
    private shown = new Map<string, Notification>()

    add (id: string, notification: Notification): void {
        this.shown.delete(id)
        this.shown.set(id, notification)
        notification.addEventListener('close', () => {
            if (this.shown.get(id) === notification) {
                this.shown.delete(id)
            }
        })
        if (this.shown.size > MAX_CLOSABLE_NOTIFICATIONS) {
            this.shown.delete(this.shown.keys().next().value!)
        }
    }

    close (id: string): void {
        this.shown.get(id)?.close()
        this.shown.delete(id)
    }
}
