/**
 * The sign that this screen is shared, in every view of the window. Not a
 * component: it has to stay whatever else the app shows.
 */
export class SharingBadge {
    private element = document.createElement('div')
    private text = document.createElement('span')

    constructor (stop: () => void) {
        this.element.className = 'vnc-sharing-badge'
        this.element.setAttribute('role', 'status')
        Object.assign(this.element.style, {
            position: 'fixed', bottom: '12px', left: '50%', transform: 'translateX(-50%)', zIndex: '3000',
            display: 'flex', alignItems: 'center', gap: '10px', padding: '6px 8px 6px 14px', borderRadius: '18px',
            background: '#b3261e', color: '#fff', fontSize: '13px', boxShadow: '0 2px 10px rgba(0, 0, 0, .4)',
        })
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = 'Stop'
        Object.assign(button.style, { border: '0', borderRadius: '12px', padding: '3px 12px', background: '#fff', color: '#b3261e', fontWeight: '600', cursor: 'pointer' })
        button.addEventListener('click', stop)
        this.element.append(this.text, button)
        this.update(0)
        document.body.appendChild(this.element)
    }

    update (viewers: number): void {
        this.text.textContent = viewers ? `Your screen is shared: ${viewers} ${viewers === 1 ? 'viewer' : 'viewers'}` : 'Your screen can be viewed: nobody is watching'
    }

    remove (): void {
        this.element.remove()
    }
}
