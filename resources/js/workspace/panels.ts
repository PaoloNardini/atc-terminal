import { waypointControls } from './waypoint-controls'
import { utcClock } from '../../../src/shared/utc-clock'
import { mountCoordinationEditor } from './coordination-editor'
import {
  AIRCRAFT_TYPES,
  aircraftProfile,
  runwaySuitabilityIssue,
} from '../../../src/core/aircraft-types'
import { mountAirportSelector } from './airport-selector'
import type { WorkspaceSpeech } from './speech'
import { CommandComposer } from './command-composer'
import type { PreviewTarget } from '../../../src/shared/route-preview'
import {
  resolveRoutePreview,
  routeConstraintText,
} from '../../../src/shared/route-preview'
import type { RoutePreview } from './route-preview'
import { renderOperations, flightTiming } from './operations'
import type { GroupPanelPartInitParameters, IContentRenderer } from 'dockview'
import { Canvas } from '../graphic/canvas'
import { defaultRadarSettings, mapLayerControls } from '../graphic/view'
import type { Connection } from '../socket'
import { SocketMsgType } from '../../../src/core/entities/SocketMsgType'
import type { PlaneSnapshot } from '../../../src/shared/protocol'
import { titles, type Panel, type PanelSettings } from './model'
import type { WorkspaceStore } from './coordination'

export const registry = {
  radar: {
    title: titles.radar,
    aircraftCommands: true,
    simulationCommands: true,
  },
  strips: {
    title: titles.strips,
    aircraftCommands: true,
    simulationCommands: true,
  },
  communications: {
    title: titles.communications,
    aircraftCommands: true,
    simulationCommands: true,
  },
  schedule: {
    title: titles.schedule,
    aircraftCommands: false,
    simulationCommands: true,
  },
  metar: {
    title: titles.metar,
    aircraftCommands: false,
    simulationCommands: false,
  },
  runways: {
    title: titles.runways,
    aircraftCommands: false,
    simulationCommands: true,
  },
  controls: {
    title: titles.controls,
    aircraftCommands: false,
    simulationCommands: true,
  },
} as const
export const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = '',
  text = ''
) => {
  const e = document.createElement(tag)
  e.className = className
  e.textContent = text
  return e
}
export const button = (
  title: string,
  action: () => void | Promise<void>,
  error: (text: string) => void
) => {
  const b = element('button', '', title)
  b.type = 'button'
  b.addEventListener('click', () => {
    try {
      void Promise.resolve(action()).catch((e) => error(String(e)))
    } catch (e) {
      error(String(e))
    }
  })
  return b
}
export type PanelHost = {
  speech: WorkspaceSpeech
  routePreview: RoutePreview
  restoreSavedLayout: () => Promise<void>
  store: WorkspaceStore
  connection: Connection
  getPanel: (id: string) => Panel | undefined
  notice: (text: string) => void
  detach: (id: string) => void
  attach: (id: string) => void
  move: (id: string, direction: 'right' | 'below' | 'tab') => void
}

export class PanelRenderer implements IContentRenderer {
  readonly element = element('section', 'panel')
  private panelApi?: GroupPanelPartInitParameters['api']
  private sizeInputs?: { width: HTMLInputElement; height: HTMLInputElement }
  private panel!: Panel
  private settings!: PanelSettings
  private canvas?: Canvas
  private disposed = false
  private active = false
  private visible = true
  private acquiring = false
  private release?: () => void
  private unsub?: () => void
  private sdkDisposables: { dispose: () => void }[] = []
  private input?: HTMLInputElement
  private composer?: CommandComposer
  private atcVoice?: HTMLInputElement
  private voice?: HTMLInputElement
  private result?: HTMLElement
  private body?: HTMLElement
  private radarHost?: HTMLElement
  private routeDetails?: HTMLElement
  private routeDetailsSignature = ''
  private stripsGeneration = ''
  private dismissedStrips = new Set<string>()
  private rows = new Map<string, HTMLButtonElement>()
  private coordinationEditor?: ReturnType<typeof mountCoordinationEditor>
  private inventoryGeneration = ''
  private airportSelector?: ReturnType<typeof mountAirportSelector>
  private aircraftSelect?: HTMLSelectElement
  private addAircraftButton?: HTMLButtonElement
  private busy = false
  private initReady = false
  private pendingRefresh?: number
  constructor(private host: PanelHost) {}
  init(params: GroupPanelPartInitParameters) {
    this.panelApi = params.api
    const panel = this.host.getPanel(params.api.id)
    if (!panel) throw Error('Unknown panel instance')
    this.panel = panel
    this.settings = structuredClone(panel.settings)
    this.element.dataset.panelId = panel.id
    this.element.setAttribute('aria-label', panel.title)
    this.visible = params.api.isVisible
    this.sdkDisposables.push(
      params.api.onDidVisibilityChange((e) => {
        this.visible = e.isVisible
        this.canvas?.setVisible(this.visible)
        if (this.visible) this.refresh('snapshot')
      })
    )
    this.retryOwnership()
  }
  retryOwnership() {
    if (this.active || this.acquiring || this.disposed) return
    this.acquiring = true
    void this.host.store
      .acquirePanel(this.panel.id, (release) => {
        if (this.disposed) {
          release()
          return
        }
        this.release = release
        this.active = true
        this.mount()
      })
      .then((owned) => {
        this.acquiring = false
        if (!owned && !this.disposed)
          this.element.textContent =
            'This panel is open in another window. Close it there or use Recover here in the panel list.'
      })
      .catch((e) => this.host.notice(String(e)))
  }
  private mount() {
    const current = this.host.getPanel(this.panel.id)
    if (current) {
      this.panel = current
      this.settings = structuredClone(current.settings)
    }
    this.element.replaceChildren()
    const toolbar = element('div', 'panel-toolbar')
    toolbar.append(
      button('Detach', () => this.host.detach(this.panel.id), this.host.notice)
    )
    if (this.host.store.token !== 'main')
      toolbar.append(
        button(
          'Attach back',
          () => this.host.attach(this.panel.id),
          this.host.notice
        )
      )
    toolbar.append(
      button(
        'Move right',
        () => this.host.move(this.panel.id, 'right'),
        this.host.notice
      ),
      button(
        'Move below',
        () => this.host.move(this.panel.id, 'below'),
        this.host.notice
      ),
      button(
        'Tab with next',
        () => this.host.move(this.panel.id, 'tab'),
        this.host.notice
      ),
      button(
        'Hide',
        async () => {
          await this.flush()
          await this.host.store.act({
            type: 'hide',
            id: this.panel.id,
            hidden: true,
          })
        },
        this.host.notice
      )
    )
    const size = element('details', 'panel-size'),
      summary = element('summary', '', 'Size')
    const width = element('input'),
      height = element('input')
    for (const [input, label, min] of [
      [width, 'Panel width', 230],
      [height, 'Panel height', 150],
    ] as const) {
      input.type = 'number'
      input.min = String(min)
      input.max = '8000'
      input.setAttribute('aria-label', label)
    }
    width.value = String(Math.round(this.panelApi?.width ?? 500))
    height.value = String(Math.round(this.panelApi?.height ?? 400))
    this.sizeInputs = { width, height }
    size.append(
      summary,
      width,
      height,
      button(
        'Apply size',
        () => {
          const w = Number(width.value),
            h = Number(height.value)
          if (
            !Number.isFinite(w) ||
            !Number.isFinite(h) ||
            w < 230 ||
            h < 150 ||
            w > 8000 ||
            h > 8000
          ) {
            this.host.notice(
              'Panel size must be 230–8000 pixels wide and 150–8000 pixels high.'
            )
            return
          }
          this.panelApi?.setSize({ width: w, height: h })
          size.open = false
        },
        this.host.notice
      )
    )
    toolbar.append(size)
    this.element.append(toolbar)
    this.body = element('div', `panel-body ${this.panel.type}-body`)
    this.element.append(this.body)
    if (this.panel.type === 'controls') this.mountControls()
    else if (['schedule', 'metar', 'runways'].includes(this.panel.type))
      this.mountOperations()
    else {
      this.mountCommand()
      if (this.panel.type === 'radar') void this.mountRadar()
      else if (this.panel.type === 'strips') this.mountStrips()
      else if (this.panel.type === 'communications') this.mountSpeech()
    }
    this.unsub = this.host.connection.subscribe((change, planeId) => {
      if (
        (this.panel.type === 'strips' && change === 'plane') ||
        (this.panel.type === 'communications' && change === 'radio')
      ) {
        if (!this.visible || this.pendingRefresh !== undefined) return
        this.pendingRefresh = requestAnimationFrame(() => {
          this.pendingRefresh = undefined
          this.refresh(change)
        })
      } else this.refresh(change, planeId)
    })
    this.refresh('snapshot')
  }
  private persist() {
    if (!this.disposed)
      void this.flush().catch((e) => this.host.notice(String(e)))
  }
  beginTransfer() {
    this.element.inert = true
  }
  cancelTransfer() {
    if (!this.disposed) this.element.inert = false
  }
  async flush() {
    if (this.active && !this.disposed) {
      if (this.canvas) this.settings.radar = this.canvas.getSettings()
      await this.host.store.act({
        type: 'settings',
        id: this.panel.id,
        settings: structuredClone(this.settings),
      })
    }
  }
  saveOnClose() {
    if (!this.active || this.disposed) return
    if (this.canvas) this.settings.radar = this.canvas.getSettings()
    this.host.store.finish({
      type: 'settings',
      id: this.panel.id,
      settings: structuredClone(this.settings),
    })
  }
  private mountCommand() {
    const form = element('form', 'command-form')
    this.input = element('input')
    this.input.id = `command-${this.panel.id}`
    this.input.autocomplete = 'off'
    this.input.maxLength = 512
    this.input.placeholder = 'Callsign and instruction · e.g. PLANE0 H270'
    this.input.setAttribute('aria-label', `${this.panel.title} command`)
    this.input.value = this.settings.draft
    this.input.addEventListener('input', () => {
      this.settings.draft = this.input!.value
      const selected = this.host.connection.state.planes.get(
        this.settings.selectedPlaneId ?? ''
      )
      if (
        this.settings.selectedPlaneId &&
        (!selected ||
          this.input!.value.toUpperCase().trim().split(/\s+/)[0] !==
            selected.callsign)
      )
        this.settings.selectedPlaneId = undefined
      const token = this.input!.value.toUpperCase().trim().split(/\s+/)[0]
      const matching = [...this.host.connection.state.planes.values()].filter(
        (p) => p.callsign === token
      )
      const plane = matching.length === 1 ? matching[0] : undefined
      if (plane) {
        this.settings.selectedPlaneId = plane.id
        this.host.routePreview.select({
          planeId: plane.id,
          flightId: plane.scheduleId,
        })
      }
      this.persist()
    })
    this.input.addEventListener('focus', () => {
      const request = this.host.routePreview.waypointRequest
      if (request && request.inputId !== this.input!.id)
        this.host.routePreview.cancelWaypoint(request.inputId)
    })
    const send = element('button', '', 'Send')
    send.type = 'submit'
    this.result = element('div', 'command-result')
    this.result.setAttribute('role', 'status')
    this.result.setAttribute('aria-live', 'polite')
    form.append(this.input, send)
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      void this.send(this.input!.value)
    })
    this.element.append(form, this.result)
    this.composer = new CommandComposer(
      this.input,
      () => ({
        state: this.host.connection.state,
        selectedId: this.settings.selectedPlaneId,
        enabled: !this.busy,
      }),
      (id) => {
        this.settings.selectedPlaneId = id
      },
      {
        request: (key) =>
          this.host.routePreview.requestWaypoint(this.input!.id, key),
        cancel: () => this.host.routePreview.cancelWaypoint(this.input!.id),
        active: () =>
          this.host.routePreview.waypointRequest?.inputId === this.input?.id,
      }
    )
  }
  private async send(text: string) {
    if (this.busy || !text.trim() || this.disposed) return
    const capability = registry[this.panel.type]
    if (!text.trim().startsWith('!') && !capability.aircraftCommands) {
      this.result!.textContent =
        'Select an aircraft in radar or strips to issue instructions.'
      return
    }
    this.busy = true
    this.composer?.close()
    if (this.input) this.host.routePreview.cancelWaypoint(this.input.id)
    if (this.result) this.result.textContent = 'Processing…'
    try {
      const reply = await this.host.connection.sendMessage(
        SocketMsgType.MSG_TALK,
        text,
        {
          panelId: this.panel.id,
          planeId: text.trim().startsWith('!')
            ? undefined
            : this.settings.selectedPlaneId,
        }
      )
      if (this.disposed) return
      if (this.result)
        this.result.textContent = `${reply.status}: ${reply.message}${reply.appliedActions.length ? ' — ' + reply.appliedActions.join('; ') : ''}`
      if (reply.status === 'success' && this.input?.value === text) {
        this.input.value = ''
        this.settings.draft = ''
        this.persist()
      }
      if (reply.status === 'success' && reply.appliedActions.includes('START'))
        await this.host.restoreSavedLayout()
    } finally {
      this.busy = false
      this.updateEnabled()
    }
  }
  private select = (plane: PlaneSnapshot) => {
    this.host.routePreview.select({
      planeId: plane.id,
      flightId: plane.scheduleId,
    })
    this.settings.selectedPlaneId = plane.id
    this.settings.draft = `${plane.callsign} `
    if (this.input) {
      this.input.value = this.settings.draft
      this.input.focus()
    }
    this.persist()
    this.refresh('plane')
    this.composer?.refresh()
  }
  private async mountRadar() {
    const controls = element('div', 'radar-filters')
    const radar = { ...defaultRadarSettings(), ...this.settings.radar }
    const waypoints = waypointControls(() => this.canvas, radar)
    controls.append(waypoints.root)
    for (const [key, title] of [
      ['navigation', 'Map'],
      ...mapLayerControls.filter(
        ([key]) => key === 'pointLabels' || key === 'grid'
      ),
      ['labels', 'Aircraft labels'],
      ['trails', 'Vectors'],
    ] as const) {
      const label = element('label')
      const checkbox = element('input')
      checkbox.type = 'checkbox'
      checkbox.checked = radar[key] ?? key !== 'grid'
      checkbox.addEventListener('change', () =>
        this.canvas?.setFilters({ [key]: checkbox.checked })
      )
      label.append(checkbox, document.createTextNode(title))
      controls.append(label)
    }
    const sizeLabel = element('label', '', 'Label size '),
      size = element('select')
    size.setAttribute('aria-label', 'Radar label size')
    for (const value of ['small', 'medium', 'large'] as const) {
      const option = element(
        'option',
        '',
        value[0].toUpperCase() + value.slice(1)
      )
      option.value = value
      size.append(option)
    }
    size.value = radar.labelSize ?? 'small'
    size.addEventListener('change', () =>
      this.canvas?.setFilters({
        labelSize: size.value as 'small' | 'medium' | 'large',
      })
    )
    sizeLabel.append(size)
    controls.append(sizeLabel)
    const search = element('input')
    search.placeholder = 'Filter callsign'
    search.setAttribute('aria-label', 'Radar callsign filter')
    search.value = radar.filter
    search.addEventListener('input', () =>
      this.canvas?.setFilters({ filter: search.value.slice(0, 128) })
    )
    controls.append(
      search,
      button('Center', () => this.canvas?.center(), this.host.notice)
    )
    this.radarHost = element('div', 'radar-host')
    this.radarHost.setAttribute('aria-busy', 'true')
    const canvas = element('canvas')
    this.routeDetails = element('aside', 'route-details')
    this.routeDetails.hidden = true
    this.routeDetails.setAttribute('aria-label', 'Route details')
    this.radarHost.append(canvas, this.routeDetails)
    this.body!.append(controls, this.radarHost)
    const graphic = new Canvas({
      element: canvas,
      input: this.input,
      onSelect: this.select,
      onWaypoint: (name) => this.host.routePreview.chooseWaypoint(name),
      onPreview: (plane, pinned) =>
        this.startRoutePreview({ planeId: plane.id }, pinned),
      selectedId: this.settings.selectedPlaneId,
      settings: radar,
      onChange: (value) => {
        this.settings.radar = value
        waypoints.refresh()
        this.persist()
      },
    })
    this.canvas = graphic
    try {
      await graphic.init()
      if (this.disposed) return
      graphic.connect(this.host.connection)
      graphic.setVisible(this.visible)
      this.initReady = true
      this.radarHost.setAttribute('aria-busy', 'false')
      this.refresh('snapshot')
    } catch (e) {
      if (!this.disposed) {
        this.radarHost.setAttribute('aria-busy', 'false')
        this.radarHost.textContent = 'Radar needs a WebGL-capable browser.'
        this.host.notice(String(e))
      }
    }
  }
  private mountSpeech() {
    const controls = element('div', 'radio-controls'),
      label = element('label')
    this.voice = element('input')
    this.voice.type = 'checkbox'
    this.voice.setAttribute('aria-label', 'Voice pilot readbacks')
    this.voice.addEventListener('change', () => {
      if (this.voice!.checked) void this.host.speech.enable()
      else this.host.speech.disable('pilot')
    })
    label.append(this.voice, document.createTextNode(' Voice pilot readbacks'))
    const atcLabel = element('label')
    this.atcVoice = element('input')
    this.atcVoice.type = 'checkbox'
    this.atcVoice.setAttribute('aria-label', 'Voice ATC commands')
    this.atcVoice.addEventListener('change', () => {
      if (this.atcVoice!.checked) void this.host.speech.enable('atc')
      else this.host.speech.disable('atc')
    })
    atcLabel.append(
      this.atcVoice,
      document.createTextNode(' Voice ATC commands')
    )
    controls.append(label, atcLabel)
    this.element.insertBefore(controls, this.body!)
    this.speechChanged()
  }
  speechChanged() {
    if (this.atcVoice) {
      this.atcVoice.checked = this.host.speech.atcEnabled
      this.atcVoice.disabled =
        !this.host.speech.supported || this.host.speech.pending
      this.atcVoice.title =
        'Different English voice when installed; distinct pitch otherwise'
    }
    if (this.voice) {
      this.voice.checked = this.host.speech.enabled || this.host.speech.pending
      this.voice.disabled =
        !this.host.speech.supported || this.host.speech.pending
      this.voice.title = this.host.speech.supported
        ? 'One speaking window per workspace'
        : 'Speech synthesis is unavailable in this browser'
    }
  }
  private mountStrips() {
    this.coordinationEditor = mountCoordinationEditor(
      this.body!,
      this.host.connection
    )
    const tools = element('div', 'strip-tools')
    tools.setAttribute('role', 'group')
    tools.setAttribute('aria-label', 'Strip traffic filter')
    for (const [value, title] of [
      ['arrival', 'Arrivals'],
      ['departure', 'Departures'],
      ['all', 'All'],
    ] as const) {
      const control = button(
        title,
        () => {
          this.settings.stripView = value
          this.persist()
          this.refresh('plane')
        },
        this.host.notice
      )
      control.dataset.stripView = value
      tools.append(control)
    }
    this.body!.append(tools, element('div', 'strips-list'))
  }
  private complexitySelect() {
    const select = element('select')
    select.setAttribute('aria-label', 'Simulation complexity')
    for (const [index, title] of [
      '1 · Easy',
      '2 · Relaxed',
      '3 · Moderate',
      '4 · Busy',
      '5 · Difficult',
    ].entries()) {
      const option = element('option', '', title)
      option.value = String(index + 1)
      select.append(option)
    }
    select.value = String(
      this.settings.complexity ?? this.host.connection.state.traffic.complexity
    )
    select.addEventListener('change', () => {
      this.settings.complexity = Number(select.value)
      this.persist()
    })
    return select
  }
  private mountOperations() {
    if (this.panel.type === 'runways') {
      this.result = element('div', 'command-result')
      this.result.setAttribute('role', 'status')
      this.element.append(this.result)
    }
    if (this.panel.type === 'schedule') {
      this.result = element('div', 'command-result')
      this.result.setAttribute('role', 'status')
      const tools = element('div', 'control-buttons')
      const complexity = this.complexitySelect()
      tools.append(
        complexity,
        button(
          'Start/Reset simulation',
          () => this.send(`!START ${complexity.value}`),
          this.host.notice
        )
      )
      this.body!.append(tools)
      this.element.append(this.result)
    }
    this.body!.append(element('div', 'operations-content'))
    if (this.panel.type === 'schedule')
      this.body!.addEventListener('contextmenu', (event) => {
        if ((event.target as HTMLElement).closest('.schedule-flight'))
          event.preventDefault()
      })
    if (this.panel.type === 'schedule')
      this.body!.addEventListener('pointerdown', (event) => {
        if (event.button !== 0 && event.button !== 2) return
        const row = (event.target as HTMLElement).closest<HTMLElement>(
          '.schedule-flight'
        )
        if (row?.dataset.flightId)
          this.startRoutePreview(
            { flightId: row.dataset.flightId },
            event.button === 2
          )
      })
  }

  private mountControls() {
    this.airportSelector = mountAirportSelector(
      this.body!,
      async (icao) => {
        await this.send(`!LS ${icao}`)
      },
      () => this.host.connection.state.synchronized && !this.busy
    )
    this.result = element('div', 'command-result')
    this.result.setAttribute('role', 'status')
    const actions = element('div', 'control-buttons')
    const aircraft = element('select')
    aircraft.setAttribute('aria-label', 'Aircraft type')
    aircraft.append(new Option('Auto — compatible aircraft', 'AUTO'))
    for (const type of AIRCRAFT_TYPES) {
      const profile = aircraftProfile(type)
      aircraft.append(
        new Option(`${type} · ${profile.name} · ${profile.category}`, type)
      )
    }
    aircraft.value = this.settings.aircraftType ?? 'AUTO'
    aircraft.addEventListener('change', () => {
      this.settings.aircraftType =
        aircraft.value as PanelSettings['aircraftType']
      this.persist()
    })
    this.aircraftSelect = aircraft
    this.addAircraftButton = button(
      'Add aircraft',
      () =>
        this.send(aircraft.value === 'AUTO' ? '!P+' : `!P+ ${aircraft.value}`),
      this.host.notice
    )
    actions.append(aircraft, this.addAircraftButton)
    for (const [label, text] of [
      ['Pause', '!PAUSE'],
      ['Resume', '!RESUME'],
      ['×1', '!X1'],
      ['×2', '!X2'],
      ['×3', '!X3'],
      ['×5', '!X5'],
    ])
      actions.append(button(label, () => this.send(text), this.host.notice))
    const complexity = this.complexitySelect()
    actions.append(
      complexity,
      button(
        'Start/Reset simulation',
        () => this.send(`!START ${complexity.value}`),
        this.host.notice
      )
    )
    this.body!.append(
      element('p', 'control-clock'),
      actions,
      element('p', 'scenario-label'),
      element('details', 'procedure-inventory')
    )
    this.element.append(this.result)
  }
  private updateEnabled() {
    this.airportSelector?.refresh()
    for (const control of this.element.querySelectorAll<HTMLButtonElement>(
      '.command-form button,.control-buttons button,.runway-status'
    ))
      control.disabled = !this.host.connection.state.synchronized || this.busy
    if (this.aircraftSelect && this.addAircraftButton) {
      const scenario = this.host.connection.state.scenario,
        airport = scenario?.airports[0]?.icao,
        runways =
          scenario?.runways.filter((r) => !airport || r.icao === airport) ?? []
      let available = 0
      for (const option of Array.from(this.aircraftSelect.options)) {
        if (option.value === 'AUTO') continue
        const profile = aircraftProfile(option.value)
        option.disabled = !runways.some(
          (r) =>
            !runwaySuitabilityIssue(profile, r, 'landing') &&
            !runwaySuitabilityIssue(profile, r, 'takeoff')
        )
        if (!option.disabled) available++
      }
      if (
        this.host.connection.state.synchronized &&
        scenario?.runways.length &&
        this.aircraftSelect.selectedOptions[0]?.disabled
      ) {
        this.aircraftSelect.value = 'AUTO'
        this.settings.aircraftType = 'AUTO'
        this.persist()
      }
      this.aircraftSelect.disabled =
        !this.host.connection.state.synchronized || this.busy
      this.addAircraftButton.disabled ||= available === 0
    }
  }
  refresh(change: string, planeId?: string) {
    if (this.disposed || !this.active) return
    this.updateEnabled()
    this.composer?.refresh()
    if (!this.visible) return
    const state = this.host.connection.state
    if (
      this.settings.selectedPlaneId &&
      !this.settings.draft &&
      state.synchronized &&
      !state.planes.has(this.settings.selectedPlaneId)
    )
      this.settings.selectedPlaneId = undefined
    if (['schedule', 'metar', 'runways'].includes(this.panel.type)) {
      renderOperations(
        this.body!.querySelector('.operations-content')!,
        this.panel.type,
        state,
        '',
        (icao, runway) => {
          void this.send(`!RWY ${icao} ${runway}`).catch((e) =>
            this.host.notice(String(e))
          )
        },
        !state.synchronized || this.busy
      )
    } else if (this.panel.type === 'radar' && this.canvas && this.initReady) {
      if (change === 'snapshot')
        this.canvas.replaceState(state.scenario, [...state.planes.values()])
      else if (change === 'plane' && planeId) {
        const plane = state.planes.get(planeId)
        if (plane) this.canvas.upsertPlane(plane)
      }
      this.canvas.setPendingTracks(state.traffic.pendingTracks ?? [])
      this.previewChanged()
    } else if (
      this.panel.type === 'strips' &&
      (change === 'plane' || change === 'snapshot' || change === 'time')
    ) {
      const list = this.body!.querySelector('.strips-list')!
      const direction = (plane: PlaneSnapshot) =>
        plane.schedule?.direction ??
        state.traffic.flights.find((flight) => flight.id === plane.scheduleId)
          ?.direction ??
        (plane.destination &&
        state.scenario?.airports.some(
          (airport) => airport.icao === plane.destination
        )
          ? 'arrival'
          : plane.departure &&
              state.scenario?.airports.some(
                (airport) => airport.icao === plane.departure
              )
            ? 'departure'
            : 'other')
      const matches = (kind: string) =>
        !this.settings.stripView ||
        this.settings.stripView === 'all' ||
        this.settings.stripView === kind
      for (const control of this.body!.querySelectorAll<HTMLButtonElement>(
        '[data-strip-view]'
      ))
        control.setAttribute(
          'aria-pressed',
          String(
            control.dataset.stripView === (this.settings.stripView ?? 'all')
          )
        )
      const generation = `${state.simulationId}/${state.generation}`
      if (this.stripsGeneration !== generation) {
        this.stripsGeneration = generation
        this.dismissedStrips.clear()
      }
      // A missed approach restores a previously dismissed aircraft to the strip list.
      for (const plane of state.planes.values())
        if (plane.operations?.responsibility !== 'transferred')
          this.dismissedStrips.delete(plane.id)
      const planes = [...state.planes.values()]
        .filter(
          (plane) =>
            matches(direction(plane)) &&
            !(
              plane.operations?.responsibility === 'transferred' &&
              this.dismissedStrips.has(plane.id)
            )
        )
        .sort((a, b) => a.callsign.localeCompare(b.callsign))
      const upcoming = state.traffic.flights.filter(
        (f) => !f.planeId && matches(f.direction)
      )
      const stripKey = (plane: PlaneSnapshot) =>
        plane.scheduleId ? `flight:${plane.scheduleId}` : plane.id
      const ids = new Set([
        ...planes.map(stripKey),
        ...upcoming.map((f) => `flight:${f.id}`),
      ])
      const stripRow = (key: string) => {
        let row = this.rows.get(key)
        if (!row) {
          row = element('button', 'flight-strip')
          row.type = 'button'
          row.addEventListener('contextmenu', (event) => event.preventDefault())
          row.addEventListener('pointerdown', (event) => {
            if (event.button === 0 || event.button === 2)
              this.startRoutePreview(
                row!.dataset.planeId
                  ? { planeId: row!.dataset.planeId }
                  : { flightId: row!.dataset.flightId },
                event.button === 2
              )
          })
          row.addEventListener('click', () => {
            const latest = state.planes.get(row!.dataset.planeId ?? '')
            if (latest) this.select(latest)
          })
          this.rows.set(key, row)
        }
        return row
      }
      for (const [id, row] of this.rows)
        if (!ids.has(id)) {
          row.remove()
          this.rows.delete(id)
        }
      const arrivals = element('div', 'strip-group')
      arrivals.append(element('h3', '', 'Arrivals'))
      const departures = element('div', 'strip-group')
      departures.append(element('h3', '', 'Departures'))
      const other = element('div', 'strip-group')
      other.append(element('h3', '', 'Other traffic'))
      list.replaceChildren(arrivals, departures, other)
      for (const plane of planes) {
        const row = stripRow(stripKey(plane))
        const local = !plane.control || plane.control === 'local'
        const offered = plane.operations?.handoffOffered
        row.className = `flight-strip ${plane.operations?.responsibility === 'transferred' ? 'transferred' : local ? 'on-frequency' : offered ? 'handoff-ready' : 'awaiting-handoff'}`
        const elapsed = Math.max(
          0,
          state.time.elapsedSeconds -
            (plane.operations?.handoffOfferedAt ?? state.time.elapsedSeconds)
        )
        row.style.animationDelay = `-${elapsed}s`
        row.dataset.planeId = plane.id
        if (plane.scheduleId) row.dataset.flightId = plane.scheduleId
        row.textContent = `${plane.callsign}  ${plane.aircraft}${plane.category ? ` · ${plane.category}` : ''}  ${plane.phase ?? ''}\nFL ${Math.floor(plane.fl / 100)} → ${Math.floor(plane.fl_target / 100)}  ·  ${Math.floor(plane.speed)} → ${Math.floor(plane.speed_target)} kt  ·  HDG ${Math.floor(plane.heading)} → ${Math.floor(plane.heading_target)}\n${plane.departure ?? '—'} → ${plane.destination ?? '—'}  ·  ${plane.procedure ?? plane.navigation?.mode ?? 'Vector'}`
        row.textContent += `\n${plane.control === 'tower' ? 'TWR frequency' : plane.control === 'enroute' ? 'ATC frequency' : 'On frequency'}${plane.operations?.releaseRequested && plane.control !== 'local' ? ` · REL coordinating${plane.operations?.releaseReadyAt !== undefined ? ` · ${Math.max(0, Math.ceil(plane.operations.releaseReadyAt - state.time.elapsedSeconds))}s` : ''}` : ''}${plane.squack ? ` · SQ ${plane.squack}` : ''}${plane.identifying ? ' · IDENT' : ''}`
        row.setAttribute(
          'aria-pressed',
          String(plane.id === this.settings.selectedPlaneId)
        )
        if (plane.operations)
          row.textContent += `\nClearance r${plane.operations.revision} · ${plane.operations.status} · ${plane.operations.limit ?? 'no finite limit'}${plane.operations.fallback ? ` · fallback ${plane.operations.fallback}` : ''}${plane.operations.groundDeadline !== undefined && plane.phase === 'GroundTransit' ? ` · ready in ${Math.max(0, Math.ceil(plane.operations.groundDeadline - state.time.elapsedSeconds))}s` : ''}${plane.operations.issue ? ` · ${plane.operations.issue}` : ''}`
        if (plane.approach)
          row.textContent += `\n${plane.approach.kind} ${plane.approach.procedure} RWY ${plane.approach.runway} · ${plane.approach.phase} · ${plane.approach.verticalMode}${plane.approach.reason ? ` · ${plane.approach.reason}` : ''}`
        if (plane.operations?.landingProfile && plane.approach)
          row.textContent += `\nLanding profile: ${plane.operations.landingProfile}`
        const flight =
          plane.schedule ??
          state.traffic.flights.find((f) => f.id === plane.scheduleId)
        if (flight)
          row.textContent += `\n${flightTiming(flight, state.time.elapsedSeconds)} · RWY ${flight.runway}`
        const group =
          direction(plane) === 'arrival'
            ? arrivals
            : direction(plane) === 'departure'
              ? departures
              : other
        if (plane.operations?.responsibility === 'transferred') {
          const close = element('span', 'strip-close', '×')
          close.setAttribute('role', 'button')
          close.setAttribute('aria-label', `Dismiss ${plane.callsign} strip`)
          close.tabIndex = 0
          const dismiss = (event: Event) => {
            event.stopPropagation()
            event.preventDefault()
            this.dismissedStrips.add(plane.id)
            row.remove()
          }
          close.addEventListener('pointerdown', (event) =>
            event.stopPropagation()
          )
          close.addEventListener('click', dismiss)
          close.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') dismiss(event)
          })
          row.append(close)
        }
        group.append(row)
      }
      for (const flight of upcoming) {
        const row = stripRow(`flight:${flight.id}`)
        row.className = 'flight-strip inactive-strip'
        row.dataset.flightId = flight.id
        delete row.dataset.planeId
        row.textContent = `${flight.callsign}  ${flight.aircraft}${flight.category ? ` · ${flight.category}` : ''} · ${flight.status === 'blocked' ? 'Blocked' : 'Planned'}\n${flight.departure} → ${flight.destination} · ${flight.procedure} / RWY ${flight.runway}\n${flightTiming(flight, state.time.elapsedSeconds)}${flight.releaseRequested ? ' · REL ready, awaiting handoff' : ''}${flight.issue ? ` · ${flight.issue}` : ''}`
        ;(flight.direction === 'arrival' ? arrivals : departures).append(row)
      }
      for (const group of [arrivals, departures, other])
        if (group.children.length === 1) group.remove()
      if (!planes.length && !upcoming.length) {
        if (!list.querySelector('.empty'))
          list.append(element('p', 'empty', 'No aircraft match this view.'))
      } else list.querySelector('.empty')?.remove()
    } else if (
      this.panel.type === 'communications' &&
      (change === 'radio' || change === 'snapshot')
    ) {
      const fragment = document.createDocumentFragment()
      for (const entry of state.communications) {
        const row = element('p', `radio-entry ${entry.result.status}`)
        row.dataset.eventId = entry.id
        if (entry.rawCommand) {
          row.dataset.command = entry.rawCommand
          row.title = entry.rawCommand
        }
        const timestamp = entry.recordedAt
          ? new Date(entry.recordedAt)
          : undefined
        const utc =
          timestamp && Number.isFinite(timestamp.getTime())
            ? `${timestamp.toISOString().slice(11, 19)}Z`
            : '— UTC'
        row.textContent = `${utc} · ${entry.speaker === 'pilot' ? 'PILOT' : 'ATC'} · ${entry.text}`
        fragment.append(row)
      }
      if (!state.communications.length)
        fragment.append(element('p', 'empty', 'No communications yet.'))
      const follow =
        this.body!.scrollTop + this.body!.clientHeight >=
        this.body!.scrollHeight - 4
      this.body!.replaceChildren(fragment)
      if (follow) this.body!.scrollTop = this.body!.scrollHeight
    } else if (this.panel.type === 'controls') {
      this.body!.querySelector('.control-clock')!.textContent =
        `${utcClock(state.time.utcTime)} · ${state.time.paused ? 'paused' : `×${state.time.rate}`}`
      this.body!.querySelector('.scenario-label')!.textContent =
        `Airport: ${state.scenario?.name || 'select an airport to begin'}${state.scenario?.source ? ` · AIRAC ${state.scenario.source.cycle}` : ''} · ${state.planes.size} aircraft`
      const signature = `${state.simulationId}/${state.generation}`
      if (signature !== this.inventoryGeneration) {
        this.inventoryGeneration = signature
        const inventory = this.body!.querySelector('.procedure-inventory')!
        const summary = element(
          'summary',
          '',
          'All published procedures and variants'
        )
        const list = element('ul')
        for (const route of state.scenario?.atsRoutes.filter(
          (r) => r.type !== 'ATS'
        ) ?? []) {
          const item = element('li')
          const command =
            route.type === 'FINAL'
              ? `C ${route.runwayName || '<runway>'} APP ${route.name}`
              : route.type === 'APPTR'
                ? `C ${route.runwayName || '<runway>'} APP ${route.name} VIA ${route.type_number}`
                : `PROC ${route.name} VIA ${route.name2}`
          item.append(
            element('span', '', `${route.type} · `),
            element('code', '', command),
            ...(route.issue ? [element('span', '', ` — ${route.issue}`)] : [])
          )
          list.append(item)
        }
        inventory.replaceChildren(summary, list)
      }
    }
    this.selectionChanged()
  }
  private startRoutePreview(target: PreviewTarget, pinned = false) {
    const state = this.host.connection.state
    const plane = target.planeId
      ? state.planes.get(target.planeId)
      : [...state.planes.values()].find((p) => p.scheduleId === target.flightId)
    this.host.routePreview.start(
      plane ? { planeId: plane.id, flightId: plane.scheduleId } : target,
      pinned
    )
  }
  insertWaypoint(inputId: string, name: string) {
    if (
      this.active &&
      !this.disposed &&
      this.input?.id === inputId &&
      !this.composer?.acceptWaypoint(name)
    )
      this.host.notice(
        'Waypoint is ambiguous or the command changed; select a valid waypoint again.'
      )
  }
  selectionChanged() {
    this.coordinationEditor?.update(
      this.host.connection.state.planes.get(this.settings.selectedPlaneId ?? '')
    )
    if (this.disposed || !this.active) return
    const target = this.host.routePreview.selection,
      state = this.host.connection.state
    const plane = target?.planeId
      ? state.planes.get(target.planeId)
      : [...state.planes.values()].find(
          (p) => p.scheduleId === target?.flightId
        )
    const flightId = target?.flightId ?? plane?.scheduleId
    for (const row of this.element.querySelectorAll<HTMLElement>(
      '.flight-strip,.schedule-flight'
    )) {
      const selected =
        !!target &&
        ((!!plane && row.dataset.planeId === plane.id) ||
          (!!flightId && row.dataset.flightId === flightId))
      row.classList.toggle('aircraft-selected', selected)
      if (row instanceof HTMLButtonElement)
        row.setAttribute('aria-pressed', String(selected))
      else row.setAttribute('aria-current', String(selected))
    }
    this.canvas?.setSelectedPlane(plane?.id)
    this.canvas?.setWaypointPicking(!!this.host.routePreview.waypointRequest)
    this.previewChanged()
  }
  previewChanged() {
    if (!this.canvas || !this.initReady || this.disposed) return
    const state = this.host.connection.state
    const preview = resolveRoutePreview(
      this.host.routePreview.target,
      state.planes,
      state.traffic.flights,
      state.scenario
    )
    this.canvas.showRoutePreview(
      preview?.segments ?? [],
      preview?.callsign,
      preview?.legs ?? []
    )
    if (!this.routeDetails) return
    this.routeDetails.hidden = !preview
    const signature = JSON.stringify(
      preview
        ? [
            preview.callsign,
            preview.routeName,
            preview.mode,
            preview.airport,
            preview.runway,
            preview.legs,
          ]
        : null
    )
    if (signature === this.routeDetailsSignature) return
    this.routeDetailsSignature = signature
    this.routeDetails.replaceChildren()
    if (!preview) return
    this.routeDetails.append(
      element('strong', '', `${preview.callsign} · ${preview.routeName}`),
      element(
        'p',
        '',
        `${preview.mode}${preview.airport ? ` · ${preview.airport}` : ''}${preview.runway ? ` · RWY ${preview.runway}` : ''}`
      )
    )
    const list = element('ol')
    for (const leg of preview.legs) {
      const parts: string[] = []
      if (leg.heading !== undefined) parts.push(`course ${leg.heading}°`)
      if (leg.distance !== undefined) parts.push(`${leg.distance} NM`)
      const altitude = routeConstraintText(
        'altitude',
        leg.altitude_constraint,
        leg.altitude_1,
        leg.altitude_2
      )
      const speed = routeConstraintText(
        'speed',
        leg.speed_constraint,
        leg.speed_1,
        leg.speed_2
      )
      if (altitude) parts.push(altitude)
      if (speed) parts.push(speed)
      if (leg.coordinate)
        parts.push(
          `${leg.coordinate.latitude.toFixed(4)}, ${leg.coordinate.longitude.toFixed(4)}`
        )
      const item = element('li'),
        details = element('details')
      details.append(
        element(
          'summary',
          '',
          `${leg.identifier || 'Unnamed leg'} · ${leg.type ?? 'Unknown'}`
        ),
        element('p', '', parts.join(' · '))
      )
      item.append(details)
      list.append(item)
    }
    this.routeDetails.append(list)
    if (!preview.legs.length)
      this.routeDetails.append(
        element('p', '', 'No waypoint legs for the current clearance.')
      )
    this.routeDetails.append(
      element(
        'small',
        '',
        'Schematic geometry; non-geographic legs break the drawn route.'
      )
    )
  }
  focus() {
    ;(
      this.input ??
      this.element.querySelector<HTMLButtonElement>('.control-buttons button')
    )?.focus()
  }
  layout(width: number, height: number) {
    if (this.sizeInputs) {
      if (document.activeElement !== this.sizeInputs.width)
        this.sizeInputs.width.value = String(Math.round(width))
      if (document.activeElement !== this.sizeInputs.height)
        this.sizeInputs.height.value = String(Math.round(height))
    }
    if (this.radarHost)
      this.canvas?.resize(
        this.radarHost.clientWidth,
        this.radarHost.clientHeight
      )
  }
  dispose() {
    this.airportSelector?.dispose()
    if (this.disposed) return
    this.disposed = true
    if (this.pendingRefresh !== undefined)
      cancelAnimationFrame(this.pendingRefresh)
    this.unsub?.()
    for (const d of this.sdkDisposables) d.dispose()
    this.composer?.dispose()
    this.canvas?.dispose()
    this.release?.()
    this.element.replaceChildren()
  }
}
