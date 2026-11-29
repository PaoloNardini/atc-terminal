import {
  commandSuggestions,
  requestedWaypoint,
  type Suggestion,
} from './command-suggestions'
import type { DisplayState } from '../../../src/shared/display-state'

export class CommandComposer {
  private list = document.createElement('div')
  private options: Suggestion[] = []
  private active = -1
  private dismissed = false
  constructor(
    private input: HTMLInputElement,
    private context: () => {
      state: DisplayState
      selectedId?: string
      enabled: boolean
    },
    private chooseTarget: (id: string) => void,
    private waypoints: {
      request: (key: string) => void
      cancel: () => void
      active: () => boolean
    }
  ) {
    this.list.className = 'command-suggestions'
    this.list.popover = 'manual'
    this.list.id = `${input.id}-suggestions`
    this.list.role = 'listbox'
    this.list.setAttribute('aria-label', 'Suggested aircraft commands')
    this.list.hidden = true
    input.role = 'combobox'
    input.setAttribute('aria-autocomplete', 'list')
    input.setAttribute('aria-controls', this.list.id)
    input.setAttribute('aria-expanded', 'false')
    input.parentElement!.append(this.list)
    input.addEventListener('input', this.changed)
    input.addEventListener('focus', this.changed)
    input.addEventListener('click', this.changed)
    input.addEventListener('select', this.changed)
    input.addEventListener('keydown', this.keydown)
    input.addEventListener('blur', this.close)
  }
  private changed = () => {
    this.dismissed = false
    this.refresh()
  }
  refresh() {
    const { state, selectedId, enabled } = this.context()
    const request =
      state.synchronized && enabled
        ? requestedWaypoint(
            this.input.value,
            state.planes,
            state.scenario,
            selectedId
          )
        : undefined
    if (
      request &&
      !this.dismissed &&
      ((document.activeElement === this.input && document.hasFocus()) ||
        this.waypoints.active())
    )
      this.waypoints.request(`${request.planeId}/${request.prefix}`)
    else this.waypoints.cancel()
    if (
      this.dismissed ||
      document.activeElement !== this.input ||
      !state.synchronized ||
      !enabled
    ) {
      this.close()
      return
    }
    const activeText = this.options[this.active]?.text
    this.options = commandSuggestions(
      this.input.value,
      state.planes,
      state.scenario,
      selectedId
    )
    this.active = this.options.findIndex((option) => option.text === activeText)
    this.list.replaceChildren()
    for (const [index, option] of this.options.entries()) {
      const row = document.createElement('button')
      row.type = 'button'
      row.role = 'option'
      row.tabIndex = -1
      row.id = `${this.list.id}-${index}`
      row.textContent = `${option.label} · ${option.text}\n${option.reason}`
      row.addEventListener('pointerdown', (event) => event.preventDefault())
      row.addEventListener('click', () => this.choose(index))
      this.list.append(row)
    }
    this.list.hidden = !this.options.length
    this.input.setAttribute('aria-expanded', String(!!this.options.length))
    if (this.options.length) {
      const rect = this.input.getBoundingClientRect(),
        width = Math.min(this.input.parentElement!.clientWidth, innerWidth - 16)
      Object.assign(this.list.style, {
        position: 'fixed',
        margin: '0',
        left: `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`,
        right: 'auto',
        width: `${width}px`,
        top: rect.top < 120 ? `${rect.bottom + 4}px` : 'auto',
        bottom: rect.top < 120 ? 'auto' : `${innerHeight - rect.top + 4}px`,
        maxHeight: `${Math.min(260, Math.max(80, rect.top < 120 ? innerHeight - rect.bottom - 12 : rect.top - 12))}px`,
      })
      if (!this.list.matches(':popover-open')) this.list.showPopover()
    }
    this.paint()
  }
  private paint() {
    for (const [index, row] of [...this.list.children].entries())
      row.setAttribute('aria-selected', String(index === this.active))
    if (this.active >= 0) {
      this.input.setAttribute(
        'aria-activedescendant',
        `${this.list.id}-${this.active}`
      )
      ;(this.list.children[this.active] as HTMLElement)?.scrollIntoView({
        block: 'nearest',
      })
    } else this.input.removeAttribute('aria-activedescendant')
  }
  private choose(index: number) {
    const option = this.options[index]
    if (!option) return
    const fresh = commandSuggestions(
      this.input.value,
      this.context().state.planes,
      this.context().state.scenario,
      this.context().selectedId
    ).some(
      (item) => item.text === option.text && item.planeId === option.planeId
    )
    if (
      !fresh ||
      !this.context().enabled ||
      !this.context().state.synchronized
    ) {
      this.close()
      return
    }
    this.chooseTarget(option.planeId)
    this.input.value = option.text
    this.input.dispatchEvent(new Event('input', { bubbles: true }))
    this.input.setSelectionRange(
      this.input.value.length,
      this.input.value.length
    )
    if (option.step === 'action') {
      this.dismissed = false
      this.refresh()
    } else {
      this.dismissed = true
      this.close()
    }
  }
  private keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      this.dismissed = true
      this.waypoints.cancel()
      this.close()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      this.dismissed = false
      if (this.list.hidden) this.refresh()
      if (!this.options.length) return
      this.active =
        this.active < 0 && event.key === 'ArrowUp'
          ? this.options.length - 1
          : (this.active +
              (event.key === 'ArrowDown' ? 1 : -1) +
              this.options.length) %
            this.options.length
      this.paint()
    } else if (
      (event.key === 'Enter' || event.key === 'Tab') &&
      !this.list.hidden &&
      this.active >= 0
    ) {
      event.preventDefault()
      this.choose(this.active)
    }
  }
  close = () => {
    if (this.list.matches(':popover-open')) this.list.hidePopover()
    this.list.hidden = true
    this.options = []
    this.active = -1
    this.input.setAttribute('aria-expanded', 'false')
    this.input.removeAttribute('aria-activedescendant')
  }
  acceptWaypoint(name: string) {
    const { state, selectedId, enabled } = this.context()
    const request =
      state.synchronized && enabled
        ? requestedWaypoint(
            this.input.value,
            state.planes,
            state.scenario,
            selectedId
          )
        : undefined
    const matches = Object.values(state.scenario?.waypoints ?? {}).filter(
      (point) => point.name === name || point.label === name
    )
    if (!request || matches.length !== 1) return false
    this.chooseTarget(request.planeId)
    this.input.value = request.prefix + name + request.trailing
    this.input.focus()
    this.input.dispatchEvent(new Event('input', { bubbles: true }))
    this.input.setSelectionRange(
      this.input.value.length,
      this.input.value.length
    )
    if (!request.trailing) {
      this.dismissed = true
      this.close()
    } else {
      this.dismissed = false
      this.refresh()
    }
    return true
  }
  dispose() {
    this.waypoints.cancel()
    this.input.removeEventListener('input', this.changed)
    this.input.removeEventListener('focus', this.changed)
    this.input.removeEventListener('click', this.changed)
    this.input.removeEventListener('select', this.changed)
    this.input.removeEventListener('keydown', this.keydown)
    this.input.removeEventListener('blur', this.close)
    this.list.remove()
  }
}
