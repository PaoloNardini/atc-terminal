import { LatLon } from '../../../src/helpers/latlon'
import { placeLabel, LabelIndex, type Line } from './label-layout'
import {
  Application,
  BitmapFont,
  BitmapText,
  Container,
  Rectangle,
  Graphics,
} from 'pixi.js'
import type {
  PlaneSnapshot,
  PendingTrack,
  RunwaySnapshot,
  ScenarioSnapshot,
  WaypointSnapshot,
} from '../../../src/shared/protocol'
import type { RadarDisplay } from '../display'
import type { SocketFactoryInterface } from '../socket'
import { SocketMsgType } from '../../../src/core/entities/SocketMsgType'
import {
  ViewParameters,
  zoomAt,
  project,
  fitRoutePreview,
  radarLabelSize,
  defaultRadarSettings,
  defaultWaypointLayers,
  defaultAirportLayers,
  airwayVisible,
  procedureCategory,
  sameWaypoint,
  type RadarSettings,
} from './view'
import { AirwayGraphic } from './airway'
import { RunwayGraphic } from './runway'
import { WaypointGraphic } from './waypoint'
import { PlaneGraphic } from './plane'
import { GridGraphic } from './grid'

let sequence = 0
export class Canvas implements RadarDisplay {
  readonly app = new Application()
  readonly mainContainer = new Container()
  readonly parameters = new ViewParameters()
  readonly planes = new Map<string, PlaneGraphic>()
  private readonly pendingTracks = new Graphics()
  readonly routePreview = new Graphics()
  readonly routeLabels = new Container()
  readonly navigation = new Container()
  readonly trails = new Container()
  readonly symbols = new Container()
  readonly labels = new Container()
  private readonly fontFamily = `Radar${sequence++}`
  private element?: HTMLCanvasElement
  private observer?: ResizeObserver
  private resolutionQuery?: MediaQueryList
  private waypointPicking = false
  private socket?: SocketFactoryInterface
  private frame?: number
  private disposed = false
  private ready = false
  private drag?: {
    pointerId: number
    x: number
    y: number
    mapX: number
    mapY: number
    moved: boolean
  }
  private selectedId?: string
  private suppressSelection = false
  private visible = true
  private routeLabelSignature = ''
  private routeLabelItems: {
    point: { x: number; y: number }
    label: BitmapText
  }[] = []
  private previewLines: Line[] = []
  private previewSegments: { x: number; y: number }[][] = []
  private previewZoom?: number
  private previewActive = false
  private previewView?: { zoom: number; centerX: number; centerY: number }
  private previewPoints: { x: number; y: number }[] = []
  private scenario: ScenarioSnapshot | null = null
  private pointMembership = new Map<
    WaypointGraphic,
    {
      airways: ScenarioSnapshot['atsRoutes']
      procedures: ScenarioSnapshot['procedures']
    }
  >()
  private filters = defaultRadarSettings()
  constructor(
    private readonly options: {
      element?: HTMLCanvasElement
      input?: HTMLInputElement
      onSelect?: (plane: PlaneSnapshot) => void
      onWaypoint?: (name: string) => void
      onPreview?: (plane: PlaneSnapshot, pinned: boolean) => void
      onChange?: (settings: RadarSettings) => void
      settings?: RadarSettings
      selectedId?: string
    } = {}
  ) {
    this.selectedId = options.selectedId
    if (options.settings)
      this.filters = { ...defaultRadarSettings(), ...options.settings }
  }
  getSettings(): RadarSettings {
    if (!this.ready) return { ...this.filters }
    if (this.previewView) return { ...this.filters, ...this.previewView }
    return {
      ...this.filters,
      zoom: this.mainContainer.scale.x,
      centerX:
        (this.app.screen.width / 2 - this.mainContainer.x) /
        this.mainContainer.scale.x,
      centerY:
        (this.app.screen.height / 2 - this.mainContainer.y) /
        this.mainContainer.scale.x,
    }
  }
  setFilters(
    filters: Partial<Omit<RadarSettings, 'zoom' | 'centerX' | 'centerY'>>
  ) {
    Object.assign(this.filters, filters)
    this.applyFilters()
    this.changed()
  }
  setVisible(visible: boolean) {
    this.visible = visible
    if (!visible && this.frame !== undefined) {
      cancelAnimationFrame(this.frame)
      this.frame = undefined
    }
    if (visible) this.invalidate()
  }
  private changed() {
    this.options.onChange?.(this.getSettings())
  }
  private applyFilters() {
    this.navigation.eventMode = this.waypointPicking ? 'passive' : 'none'
    this.navigation.visible = this.filters.navigation
    for (const child of this.navigation.children) {
      if (child instanceof WaypointGraphic) {
        child.setPickable(
          this.waypointPicking ? this.options.onWaypoint : undefined
        )
        const layers = this.filters.waypointLayers ?? defaultWaypointLayers()
        const membership = this.pointMembership.get(child)
        child.visible =
          (child.waypoint.isNavaid &&
            layers[child.waypoint.navaidScope ?? 'enroute']) ||
          !!membership?.airways.some((route) =>
            airwayVisible(route.flightLevel, layers)
          ) ||
          !!membership?.procedures.some((route) => {
            const airport =
              layers.airports[route.icao ?? ''] ?? defaultAirportLayers()
            return airport.enabled && airport[procedureCategory(route.type)]
          })
        child.annotation.visible = this.filters.pointLabels !== false
      } else if (child instanceof RunwayGraphic) {
        const airport =
          this.filters.waypointLayers?.airports[child.runway.icao ?? ''] ??
          defaultAirportLayers()
        child.strip.visible = airport.enabled && airport.runways
        child.centerline.visible = airport.enabled && airport.centerlines
      } else if (child instanceof AirwayGraphic) {
        child.visible = airwayVisible(
          child.route.flightLevel,
          this.filters.waypointLayers ?? defaultWaypointLayers()
        )
      } else if (child instanceof GridGraphic)
        child.visible = this.filters.grid === true
    }
    for (const g of this.planes.values()) this.filterGraphic(g)
    this.invalidate()
  }

  private filterGraphic(g: PlaneGraphic) {
    const visible = g.plane.callsign
      .toUpperCase()
      .includes(this.filters.filter.toUpperCase())
    g.symbol.visible = visible
    g.trail.visible = visible && this.filters.trails
    g.annotation.visible =
      visible &&
      this.filters.labels &&
      (!g.plane.control || g.plane.control === 'local')
  }
  async init() {
    const canvas =
      this.options.element ??
      (document.getElementById('mainCanvas') as HTMLCanvasElement)
    this.element = canvas
    const host = canvas.parentElement!
    await this.app.init({
      canvas,
      width: 1280,
      height: 1024,
      preference: ['webgl'],
      resolution: window.devicePixelRatio || 1,
      autoDensity: true,
      antialias: true,
      background: 0x000000,
      autoStart: false,
      sharedTicker: false,
    })
    if (this.disposed) {
      this.app.destroy(false, { children: true, context: true, style: true })
      return
    }
    BitmapFont.install({
      name: this.fontFamily,
      style: { fontFamily: 'Courier', fontSize: 10, fill: 0xffffff },
      chars: [[' ', '~'], '↑↓'],
      resolution: Math.max(2, window.devicePixelRatio || 1),
    })
    this.ready = true
    if (this.options.settings) {
      this.mainContainer.scale.set(this.filters.zoom)
      this.parameters.currentScale = this.filters.zoom
      this.mainContainer.position.set(
        640 - this.filters.centerX * this.filters.zoom,
        512 - this.filters.centerY * this.filters.zoom
      )
    }
    this.navigation.eventMode = 'none'
    this.routePreview.eventMode = 'none'
    this.routeLabels.eventMode = 'none'
    this.trails.eventMode = 'none'
    this.labels.eventMode = 'none'
    this.mainContainer.addChild(
      this.navigation,
      this.routePreview,
      this.routeLabels,
      this.trails,
      this.symbols,
      this.labels
    )
    this.app.stage.addChild(this.mainContainer)
    this.app.stage.eventMode = 'static'
    this.app.stage.hitArea = new Rectangle(0, 0, 1280, 1024)
    this.app.stage.on('pointerdown', this.pointerDown)
    this.app.stage.on('globalpointermove', this.pointerMove)
    this.app.stage.on('pointerup', this.pointerUp)
    this.app.stage.on('pointerupoutside', this.pointerUp)
    this.app.stage.on('pointercancel', this.pointerCancel)
    canvas.addEventListener('contextmenu', this.contextMenu)
    canvas.addEventListener('wheel', this.wheel, { passive: false })
    canvas.addEventListener('lostpointercapture', this.pointerCancel)
    this.observer = new ResizeObserver(() =>
      this.resize(host.clientWidth, host.clientHeight)
    )
    this.observer.observe(host)
    this.watchResolution()
    window.addEventListener('resize', this.resolutionChanged)
    this.invalidate()
  }
  private watchResolution() {
    this.resolutionQuery?.removeEventListener('change', this.resolutionChanged)
    this.resolutionQuery = window.matchMedia(
      `(resolution: ${window.devicePixelRatio || 1}dppx)`
    )
    this.resolutionQuery.addEventListener('change', this.resolutionChanged)
  }
  private resolutionChanged = () => {
    if (this.disposed) return
    const host = this.element?.parentElement
    if (host) this.resize(host.clientWidth, host.clientHeight)
    this.watchResolution()
  }
  center() {
    if (!this.ready || this.disposed) return
    this.mainContainer.position.set(
      this.app.screen.width / 2 -
        this.parameters.screenCenterX * this.mainContainer.scale.x,
      this.app.screen.height / 2 -
        this.parameters.screenCenterY * this.mainContainer.scale.x
    )
    this.changed()
    this.invalidate()
  }
  connect(socket: SocketFactoryInterface) {
    this.socket = socket
  }
  private pointerDown = (event: import('pixi.js').FederatedPointerEvent) => {
    if (event.button !== 0) return
    this.suppressSelection = false
    this.drag = {
      pointerId: event.pointerId,
      x: event.global.x,
      y: event.global.y,
      mapX: this.mainContainer.x,
      mapY: this.mainContainer.y,
      moved: false,
    }
    this.app.canvas.setPointerCapture(event.pointerId)
  }
  private pointerMove = (event: import('pixi.js').FederatedPointerEvent) => {
    const d = this.drag
    if (!d || d.pointerId !== event.pointerId) return
    if (Math.hypot(event.global.x - d.x, event.global.y - d.y) > 3) {
      d.moved = true
      this.suppressSelection = true
    }
    if (d.moved) {
      this.mainContainer.position.set(
        d.mapX + event.global.x - d.x,
        d.mapY + event.global.y - d.y
      )
      this.invalidate()
    }
  }
  private pointerUp = (event: import('pixi.js').FederatedPointerEvent) => {
    const d = this.drag
    if (!d || d.pointerId !== event.pointerId) return
    if (this.app.canvas.hasPointerCapture(event.pointerId))
      this.app.canvas.releasePointerCapture(event.pointerId)
    this.drag = undefined
    if (d.moved) this.changed()
    if (!d.moved && event.target === this.app.stage)
      void this.socket?.sendMessage(SocketMsgType.MSG_MOUSE, {
        e: 'click',
        x: event.global.x,
        y: event.global.y,
      })
  }
  private pointerCancel = () => {
    this.drag = undefined
  }
  private contextMenu = (event: Event) => event.preventDefault()
  private wheel = (event: WheelEvent) => {
    event.preventDefault()
    const rect = this.app.canvas.getBoundingClientRect()
    const x =
        ((event.clientX - rect.left) * this.app.screen.width) / rect.width,
      y = ((event.clientY - rect.top) * this.app.screen.height) / rect.height
    const next = zoomAt(
      {
        x: this.mainContainer.x,
        y: this.mainContainer.y,
        scale: this.mainContainer.scale.x,
      },
      x,
      y,
      event.deltaY > 0 ? 0.9 : 1 / 0.9
    )
    this.mainContainer.position.set(next.x, next.y)
    this.mainContainer.scale.set(next.scale)
    this.parameters.currentScale = next.scale
    this.changed()
    this.invalidate()
  }
  resize(width: number, height: number) {
    if (!this.ready || this.disposed || width <= 0 || height <= 0) return
    const dx = (width - this.app.screen.width) / 2,
      dy = (height - this.app.screen.height) / 2
    this.mainContainer.x += dx
    this.mainContainer.y += dy
    this.app.renderer.resize(width, height, window.devicePixelRatio || 1)
    this.app.stage.hitArea = new Rectangle(0, 0, width, height)
    if (this.previewView) this.fitPreview()
    this.changed()
    this.invalidate()
  }
  invalidate = () => {
    if (
      !this.ready ||
      this.disposed ||
      !this.visible ||
      this.frame !== undefined
    )
      return
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined
      if (!this.disposed) {
        this.layoutLabels()
        this.app.render()
      }
    })
  }
  showRoutePreview(
    segments: { latitude: number; longitude: number }[][],
    callsign?: string,
    legs: {
      identifier: string
      coordinate?: { latitude: number; longitude: number }
    }[] = []
  ) {
    if (!this.ready || this.disposed) return
    this.previewActive = !!callsign
    this.previewLines = segments.flatMap((segment) =>
      segment.slice(1).map((point, index) => ({
        from: project(
          segment[index].latitude,
          segment[index].longitude,
          this.parameters
        ),
        to: project(point.latitude, point.longitude, this.parameters),
      }))
    )
    const labelSignature = JSON.stringify(callsign ? legs : [])
    if (labelSignature !== this.routeLabelSignature) {
      this.routeLabelSignature = labelSignature
      for (const child of this.routeLabels.removeChildren())
        child.destroy({ children: true, context: true, style: true })
      this.routeLabelItems = []
      const seen = new Set<string>()
      if (callsign)
        for (const leg of legs) {
          if (!leg.coordinate) continue
          const key = `${leg.identifier}/${leg.coordinate.latitude}/${leg.coordinate.longitude}`
          if (seen.has(key)) continue
          seen.add(key)
          const label = new BitmapText({
            text: leg.identifier || 'Target',
            style: {
              fontFamily: this.fontFamily,
              fontSize: 14,
              fill: 0xffd166,
            },
          })
          label.eventMode =
            this.waypointPicking && /^[A-Z0-9]{1,10}$/.test(leg.identifier)
              ? 'static'
              : 'none'
          label.cursor = label.eventMode === 'static' ? 'crosshair' : 'default'
          label.on('pointerdown', (event) => {
            if (event.button === 0) event.stopPropagation()
          })
          label.on('pointertap', (event) => {
            if (event.button === 0) {
              event.stopPropagation()
              this.options.onWaypoint?.(leg.identifier)
            }
          })
          this.routeLabels.addChild(label)
          this.routeLabelItems.push({
            label,
            point: project(
              leg.coordinate.latitude,
              leg.coordinate.longitude,
              this.parameters
            ),
          })
        }
    }
    if (callsign && segments.some((segment) => segment.length)) {
      if (!this.previewView) {
        const { zoom, centerX, centerY } = this.getSettings()
        this.previewView = { zoom, centerX, centerY }
      }
      this.previewPoints = segments
        .flat()
        .map((point) =>
          project(point.latitude, point.longitude, this.parameters)
        )
      this.fitPreview()
    } else if (this.previewView) {
      const saved = this.previewView
      this.previewView = undefined
      this.previewPoints = []
      this.mainContainer.scale.set(saved.zoom)
      this.parameters.currentScale = saved.zoom
      this.mainContainer.position.set(
        this.app.screen.width / 2 - saved.centerX * saved.zoom,
        this.app.screen.height / 2 - saved.centerY * saved.zoom
      )
    }
    this.previewSegments = segments.map((segment) =>
      segment.map((point) =>
        project(point.latitude, point.longitude, this.parameters)
      )
    )
    this.previewZoom = undefined
    const count = this.previewSegments.reduce(
      (total, segment) => total + segment.length,
      0
    )
    this.app.canvas.setAttribute(
      'aria-description',
      callsign
        ? `${callsign}: ${count ? `Assigned route preview; zoom ${this.mainContainer.scale.x.toFixed(4)}` : 'No geographic route assigned'}`
        : ''
    )
    this.invalidate()
  }
  private layoutRoutePreview(zoom: number) {
    if (this.previewZoom === zoom) return
    this.previewZoom = zoom
    this.routePreview.clear()
    for (const segment of this.previewSegments)
      for (const [index, point] of segment.entries()) {
        if (index === 0) this.routePreview.moveTo(point.x, point.y)
        else this.routePreview.lineTo(point.x, point.y)
      }
    this.routePreview.stroke({ width: 2 / zoom, color: 0xffd166, alpha: 0.95 })
    for (const segment of this.previewSegments)
      for (const point of segment)
        this.routePreview.circle(point.x, point.y, 3 / zoom)
    this.routePreview.stroke({ width: 1 / zoom, color: 0xffd166, alpha: 0.95 })
  }
  private layoutLabels() {
    const scale = this.mainContainer.scale.x,
      pan = this.mainContainer.position
    const screen = (point: { x: number; y: number }) => ({
      x: point.x * scale + pan.x,
      y: point.y * scale + pan.y,
    })
    this.layoutRoutePreview(scale)
    // Aircraft annotations retain their current 14 px screen size at every map zoom.
    for (const graphic of this.planes.values()) {
      graphic.annotation.scale.set(1 / scale)
      graphic.symbol.scale.set(1.4 / scale)
      graphic.layoutDirection(scale)
    }
    const viewport = {
      x: (-pan.x - 32) / scale,
      y: (-pan.y - 32) / scale,
      width: (this.app.screen.width + 64) / scale,
      height: (this.app.screen.height + 64) / scale,
    }
    for (const child of this.navigation.children) {
      if (child instanceof WaypointGraphic) {
        child.resizeSymbol(scale)
        child.renderable =
          child.x >= viewport.x &&
          child.x <= viewport.x + viewport.width &&
          child.y >= viewport.y &&
          child.y <= viewport.y + viewport.height
      }
      if (child instanceof RunwayGraphic) child.layout(scale)
      if (child instanceof AirwayGraphic && child.visible)
        child.layout(
          scale,
          this.filters.pointLabels !== false,
          viewport,
          radarLabelSize(this.filters.labelSize ?? 'small') - 1
        )
    }
    const occupied = new LabelIndex(
      this.previewActive
        ? [
            {
              x:
                this.app.screen.width -
                12 -
                Math.min(320, this.app.screen.width * 0.45),
              y: 0,
              width: Math.min(320, this.app.screen.width * 0.45) + 12,
              height: this.app.screen.height,
            },
          ]
        : []
    )
    const lines: Line[] = this.previewLines.map((line) => ({
      from: screen(line.from),
      to: screen(line.to),
    }))
    if (this.navigation.visible)
      for (const child of this.navigation.children)
        if (child instanceof RunwayGraphic) {
          if (child.strip.visible && child.stripSegment)
            lines.push({
              from: screen(child.stripSegment.from),
              to: screen(child.stripSegment.to),
              padding: scale,
            })
          if (child.centerline.visible && child.centerlineSegment)
            lines.push({
              from: screen(child.centerlineSegment.from),
              to: screen(child.centerlineSegment.to),
              padding: scale / 2,
            })
        }
    const mapPoints = this.navigation.children.filter(
      (child): child is WaypointGraphic => child instanceof WaypointGraphic
    )
    const reserveMarker = (point: { x: number; y: number }, radius: number) => {
      const p = screen(point)
      if (
        p.x + radius < 0 ||
        p.y + radius < 0 ||
        p.x - radius > this.app.screen.width ||
        p.y - radius > this.app.screen.height
      )
        return
      occupied.add({
        x: p.x - radius,
        y: p.y - radius,
        width: radius * 2,
        height: radius * 2,
      })
    }
    if (this.navigation.visible)
      for (const point of mapPoints)
        if (point.visible) reserveMarker(point.position, 8)
    for (const point of this.previewPoints) reserveMarker(point, 4)
    for (const { point, label } of this.routeLabelItems) {
      const bounds = label.getLocalBounds()
      const box = placeLabel(
        screen(point),
        { width: bounds.width, height: bounds.height },
        this.app.screen,
        occupied,
        lines,
        true
      )
      label.visible = !!box
      label.scale.set(1 / scale)
      if (box)
        label.position.set((box.x - pan.x) / scale, (box.y - pan.y) / scale)
    }
    const points = mapPoints
    points.sort(
      (a, b) =>
        (a.category === 'navaids' ? 0 : a.nameGroup === 'waypoints1' ? 1 : 2) -
        (b.category === 'navaids' ? 0 : b.nameGroup === 'waypoints1' ? 1 : 2)
    )
    for (const point of points) {
      const label = point.annotation
      if (
        !this.navigation.visible ||
        !point.visible ||
        !point.renderable ||
        this.filters.pointLabels === false
      ) {
        label.visible = false
        continue
      }
      label.style.fontSize = radarLabelSize(this.filters.labelSize ?? 'small')
      const anchor = screen(point.position)
      if (
        this.routeLabelItems.some(
          (item) =>
            Math.hypot(item.point.x - point.x, item.point.y - point.y) * scale <
            3
        )
      ) {
        label.visible = false
        continue
      }
      const bounds = label.getLocalBounds()
      const box = placeLabel(
        anchor,
        { width: bounds.width, height: bounds.height },
        this.app.screen,
        occupied,
        lines
      )
      label.visible = !!box
      label.scale.set(1 / scale)
      if (box)
        label.position.set(
          (box.x - anchor.x) / scale,
          (box.y - anchor.y) / scale
        )
    }
  }
  private fitPreview() {
    const next = fitRoutePreview(this.previewPoints, this.app.screen, {
      x: this.mainContainer.x,
      y: this.mainContainer.y,
      scale: this.mainContainer.scale.x,
    })
    this.mainContainer.position.set(next.x, next.y)
    this.mainContainer.scale.set(next.scale)
    this.parameters.currentScale = next.scale
  }
  addRunway = (runway: RunwaySnapshot) => {
    this.navigation.addChild(new RunwayGraphic(runway, this.parameters))
    this.invalidate()
  }
  addWaypoint = (waypoint: WaypointSnapshot) => {
    this.navigation.addChild(
      new WaypointGraphic(waypoint, this.parameters, this.fontFamily)
    )
    this.invalidate()
  }
  addGrid = () => {
    this.navigation.addChild(new GridGraphic(this.parameters))
    this.invalidate()
  }
  replaceState = (
    scenario: ScenarioSnapshot | null,
    planes: PlaneSnapshot[]
  ) => {
    if (!this.ready || this.disposed) return
    for (const graphic of this.planes.values()) graphic.destroy()
    this.planes.clear()
    for (const child of this.navigation.removeChildren())
      child.destroy({ children: true, context: true, style: true })
    // Full replacements can arrive in quick succession. Compact Pixi's released-resource
    // hashes now rather than retaining tombstones until its periodic GC pass.
    this.app.renderer.gc.run()
    this.scenario = scenario
    this.pointMembership.clear()
    if (scenario) {
      this.parameters.latitudeCenter = scenario.latitudeCenter
      this.parameters.longitudeCenter = scenario.longitudeCenter
      this.addGrid()
      for (const route of scenario.atsRoutes.filter(
        (route) => route.type === 'ATS'
      ))
        this.navigation.addChild(
          new AirwayGraphic(route, this.parameters, this.fontFamily)
        )
      for (const runway of scenario.runways) this.addRunway(runway)
      for (const waypoint of Object.values(scenario.waypoints))
        this.addWaypoint(waypoint)
    }
    for (const plane of planes.filter(
      (p) => !['AtGate', 'GroundTransit', 'Completed'].includes(p.phase ?? '')
    ))
      this.upsertPlane(plane)
    for (const [id, g] of this.planes) g.setSelected(id === this.selectedId)
    if (scenario) {
      const procedures = [...scenario.atsRoutes, ...scenario.procedures].filter(
        (route) => route.type !== 'ATS'
      )
      for (const child of this.navigation.children) {
        if (!(child instanceof WaypointGraphic)) continue
        const includes = (route: ScenarioSnapshot['atsRoutes'][number]) =>
          route.legs.some((leg) => sameWaypoint(child.waypoint, leg))
        this.pointMembership.set(child, {
          airways: scenario.atsRoutes.filter(
            (route) => route.type === 'ATS' && includes(route)
          ),
          procedures: procedures.filter(includes),
        })
      }
    }
    this.applyFilters()
    this.changed()
    this.invalidate()
  }
  getVisibleAirports() {
    if (!this.ready) return []
    return (this.scenario?.airports ?? []).filter((airport) => {
      if (!airport.coordinate) return false
      const p = project(
        airport.coordinate.latitude,
        airport.coordinate.longitude,
        this.parameters
      )
      const x = p.x * this.mainContainer.scale.x + this.mainContainer.x
      const y = p.y * this.mainContainer.scale.x + this.mainContainer.y
      return (
        x >= 0 &&
        y >= 0 &&
        x <= this.app.screen.width &&
        y <= this.app.screen.height
      )
    })
  }
  upsertPlane = (plane: PlaneSnapshot) => {
    if (!this.ready || this.disposed) return
    if (['AtGate', 'GroundTransit', 'Completed'].includes(plane.phase ?? '')) {
      const old = this.planes.get(plane.id)
      old?.destroy()
      this.planes.delete(plane.id)
      return
    }
    const existing = this.planes.get(plane.id)
    if (existing) existing.update(plane, this.parameters)
    else {
      const graphic = new PlaneGraphic(
        plane,
        this.parameters,
        this.fontFamily,
        this.select,
        this.options.onPreview
      )
      this.planes.set(plane.id, graphic)
      this.trails.addChild(graphic.trail)
      this.symbols.addChild(graphic.symbol)
      this.labels.addChild(graphic.annotation)
    }
    const graphic = this.planes.get(plane.id)
    if (graphic) this.filterGraphic(graphic)
    this.invalidate()
  }
  setPendingTracks(tracks: PendingTrack[]) {
    if (!this.ready) return
    if (!this.pendingTracks.parent) this.symbols.addChild(this.pendingTracks)
    this.pendingTracks.clear()
    for (const track of tracks) {
      const p = project(track.latitude, track.longitude, this.parameters)
      this.pendingTracks
        .rect(p.x, p.y, 6, 6)
        .stroke({ color: 0x80a090, width: 1, alpha: 0.3 })
      const nose = new LatLon(track.latitude, track.longitude).destinationPoint(
        (Math.max(track.speed, 20) / 60) * 1852,
        track.heading
      )
      const q = project(nose.lat, nose.lon, this.parameters)
      this.pendingTracks
        .moveTo(p.x + 3, p.y + 3)
        .lineTo(q.x, q.y)
        .stroke({ color: 0x80a090, width: 1, alpha: 0.3 })
    }
    this.pendingTracks.eventMode = 'none'
    this.invalidate()
  }
  setWaypointPicking(enabled: boolean) {
    this.waypointPicking = enabled
    if (!this.ready) return
    this.app.canvas.setAttribute(
      'aria-label',
      enabled
        ? 'Radar: choose a waypoint or label to complete the command'
        : 'Radar'
    )
    this.routeLabels.eventMode = enabled ? 'passive' : 'none'
    for (const { label } of this.routeLabelItems) {
      label.eventMode =
        enabled && /^[A-Z0-9]{1,10}$/.test(label.text) ? 'static' : 'none'
      label.cursor = label.eventMode === 'static' ? 'crosshair' : 'default'
    }
    this.applyFilters()
  }
  setSelectedPlane(id?: string) {
    if (this.selectedId === id) return
    this.selectedId = id
    for (const [planeId, graphic] of this.planes)
      graphic.setSelected(planeId === id)
    this.invalidate()
  }
  private select = (plane: PlaneSnapshot) => {
    if (this.suppressSelection) return
    this.selectedId = plane.id
    for (const [id, graphic] of this.planes)
      graphic.setSelected(id === this.selectedId)
    const input =
      this.options.input ??
      (document.getElementById('input') as HTMLInputElement | null)
    if (input) {
      input.value = `${plane.callsign} `
      input.focus()
    }
    this.options.onSelect?.(plane)
    this.invalidate()
  }
  dispose = () => {
    if (this.disposed) return
    this.disposed = true
    if (this.frame !== undefined) cancelAnimationFrame(this.frame)
    this.observer?.disconnect()
    window.removeEventListener('resize', this.resolutionChanged)
    this.resolutionQuery?.removeEventListener('change', this.resolutionChanged)
    // A destroyed WebGL context cannot be reused on the same canvas. Leave a clean
    // element for remount/HMR, including when disposal races asynchronous init.
    if (this.element?.isConnected)
      this.element.replaceWith(this.element.cloneNode(false))
    if (!this.ready) return // init releases its application if disposal races asynchronous setup
    this.app.canvas.removeEventListener('contextmenu', this.contextMenu)
    this.app.canvas.removeEventListener('wheel', this.wheel)
    this.app.canvas.removeEventListener(
      'lostpointercapture',
      this.pointerCancel
    )
    for (const graphic of this.planes.values()) graphic.destroy()
    this.planes.clear()
    this.app.stage.removeAllListeners()
    this.app.destroy(false, { children: true, context: true, style: true })
    BitmapFont.uninstall(this.fontFamily)
  }
}
