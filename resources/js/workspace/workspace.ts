import { WorkspaceSpeech } from './speech'
import { RoutePreview } from './route-preview'
import {
  createDockview,
  themeDark,
  type DockviewApi,
  type SerializedDockview,
} from 'dockview'
import 'dockview/dist/styles/dockview.css'
import { WorkspaceStore } from './coordination'
import { PanelRenderer, button, element, type PanelHost } from './panels'
import {
  identifier,
  panelTypes,
  settings,
  titles,
  type PanelType,
} from './model'
import type { Connection } from '../socket'

/** Placement coordination only. Each window connects to the simulation independently. */
export class Workspace implements PanelHost {
  readonly speech: WorkspaceSpeech
  readonly routePreview: RoutePreview
  readonly store: WorkspaceStore
  readonly token: string
  private api?: DockviewApi
  private renderers = new Map<string, PanelRenderer>()
  private disposed = false
  private mutating = false
  private restored = false
  private interval?: ReturnType<typeof setInterval>
  private saveTimer?: ReturnType<typeof setTimeout>
  private reconcileTimer?: ReturnType<typeof setTimeout>
  private listeners: { dispose: () => void }[] = []
  private pending = new Map<
    string,
    {
      panel: string
      epoch: number
      popup: Window | null
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private sidebar = element('div', 'panel-list')
  private dockHost = element('main', 'dock-host')
  private lastList = ''
  private epoch = -1
  private unsubscribe?: () => void
  private readySent = false
  private layoutMode = false
  readonly notice = (text: string) => {
    if (!this.disposed) {
      const label = document.getElementById('workspace-status')
      if (label) label.textContent = text
    }
  }
  constructor(readonly connection: Connection) {
    const params = new URLSearchParams(location.search)
    const workspace = params.get('workspace') ?? 'default'
    this.token = params.get('window') ?? 'main'
    if (!identifier(workspace) || !identifier(this.token))
      throw Error('Invalid workspace address')
    this.store = new WorkspaceStore(workspace, this.token, this.notice)
    this.routePreview = new RoutePreview(workspace, () => {
      for (const renderer of this.renderers.values())
        renderer.selectionChanged()
    })
    this.speech = new WorkspaceSpeech(
      workspace,
      connection,
      () => {
        for (const renderer of this.renderers.values()) renderer.speechChanged()
      },
      this.notice
    )
    this.routePreview.onWaypointChoose = (inputId, name) => {
      for (const renderer of this.renderers.values())
        renderer.insertWaypoint(inputId, name)
    }
  }
  getPanel = (id: string) => this.store.layout.panels.find((p) => p.id === id)
  async start() {
    const root = document.getElementById('workspace')!
    if (!(await this.store.start())) {
      root.replaceChildren(
        element(
          'p',
          'window-conflict',
          'This workspace window is already open. Close the original window, then reload, or open a separate workspace.'
        ),
        this.newWorkspaceButton()
      )
      return
    }
    if (this.disposed) return
    const topbar = document.getElementById('workspace-tools')!
    const toggle = button(
      'Layout',
      () => {
        this.layoutMode = !this.layoutMode
        toggle.setAttribute('aria-pressed', String(this.layoutMode))
        document.body.classList.toggle('layout-mode', this.layoutMode)
        this.api?.updateOptions({
          disableDnd: !this.layoutMode,
          locked: !this.layoutMode,
        })
        this.applyLayoutMode()
      },
      this.notice
    )
    toggle.setAttribute('aria-pressed', 'false')
    const toolbar = element('div', 'layout-tools')
    topbar.append(
      toggle,
      button('Save Layout', () => this.savePreference(), this.notice),
      toolbar
    )
    for (const type of panelTypes)
      toolbar.append(
        button(`Add ${titles[type]}`, () => this.add(type), this.notice)
      )
    toolbar.append(
      button('Reset workspace layout', () => this.resetLayout(), this.notice),
      this.newWorkspaceButton()
    )
    if (this.token !== 'main')
      toolbar.append(
        button(
          'Open main workspace',
          () => {
            this.openMain()
          },
          this.notice
        )
      )
    const aside = element('aside', 'workspace-sidebar'),
      details = element('details')
    details.open = true
    details.append(element('summary', '', 'Panels'), this.sidebar)
    aside.append(details)
    root.replaceChildren(aside, this.dockHost)
    this.dockHost.setAttribute('aria-label', 'Panel docking workspace')
    this.api = createDockview(this.dockHost, {
      theme: themeDark,
      disableFloatingGroups: true,
      disableDnd: true,
      locked: true,
      keyboardNavigation: true,
      getTabContextMenuItems: () => [],
      createComponent: () => new PanelRendererProxy(this),
      defaultRenderer: 'always',
    })
    this.listeners.push(
      this.api.onDidLayoutChange(() => {
        this.applyLayoutMode()
        this.scheduleSave()
      }),
      this.api.onDidRemovePanel((panel) => {
        queueMicrotask(() => {
          if (this.disposed || this.mutating || this.api?.getPanel(panel.id))
            return
          const definition = this.getPanel(panel.id)
          if (definition?.location === this.token && !definition.hidden)
            void this.store
              .act({ type: 'hide', id: panel.id, hidden: true })
              .catch((e) => this.notice(String(e)))
        })
      })
    )
    this.store.onChange = () => {
      if (this.disposed || this.reconcileTimer !== undefined) return
      // Dockview can resize the radar partway through removing a panel. Saving
      // its settings must not reconcile (and recreate that panel) before close completes.
      this.reconcileTimer = setTimeout(() => {
        this.reconcileTimer = undefined
        this.reconcile()
      }, 0)
    }
    this.store.onMessage = (m) => this.message(m)
    this.unsubscribe = this.connection.subscribe(() => this.ready())
    this.reconcile()
    this.ready()
    this.interval = setInterval(() => {
      for (const r of this.renderers.values()) r.retryOwnership()
      this.ready()
      if (this.pending.has('main'))
        this.store.post({ type: 'check-ready', target: 'main' })
    }, 2000)
  }
  restoreSavedLayout = async () => {
    try {
      await this.store.restorePreference()
    } catch {
      this.notice(
        'Saved layout could not be restored; current layout retained.'
      )
    }
  }
  private applyLayoutMode() {
    for (const group of this.api?.groups ?? [])
      if (group.model.header.hidden !== !this.layoutMode)
        group.model.header.hidden = !this.layoutMode
  }
  private async savePreference() {
    for (const renderer of this.renderers.values()) await renderer.flush()
    if (this.api?.panels.length)
      await this.store.act({
        type: 'dock',
        location: this.token,
        dock: this.api.toJSON(),
      })
    this.store.savePreference()
    this.notice(
      'Layout saved. It will be restored when this workspace is opened again.'
    )
  }
  private newWorkspaceButton() {
    return button(
      'New workspace',
      () => {
        const url = new URL(location.href)
        url.search = `?workspace=${crypto.randomUUID()}`
        window.open(url.href, '_blank')
      },
      this.notice
    )
  }
  register(id: string, renderer: PanelRenderer) {
    this.renderers.set(id, renderer)
  }
  unregister(id: string, renderer: PanelRenderer) {
    if (this.renderers.get(id) === renderer) this.renderers.delete(id)
  }
  private ready() {
    if (!this.readySent && this.api && this.connection.state.synchronized) {
      this.readySent = true
      this.store.post({
        type: 'ready',
        panel: new URLSearchParams(location.search).get('panel'),
      })
    }
  }
  private reconcile() {
    if (!this.api || this.disposed || this.mutating) return
    this.mutating = true
    try {
      if (this.epoch !== this.store.layout.epoch) {
        if (this.epoch >= 0) this.api.clear()
        this.epoch = this.store.layout.epoch
        this.restored = false
      }
      if (!this.restored) {
        this.restored = true
        const dock = this.store.layout.docks[this.token]
        if (dock) {
          try {
            this.restoreDock(dock)
          } catch {
            this.api.clear()
            this.notice(
              'Saved dock arrangement was invalid. Panels were restored in a default arrangement.'
            )
          }
        }
      }
      const local = this.store.layout.panels.filter(
        (p) => p.location === this.token && !p.hidden
      )
      const ids = new Set(local.map((p) => p.id))
      for (const panel of [...this.api.panels])
        if (!ids.has(panel.id)) this.api.removePanel(panel)
      for (const panel of local)
        if (!this.api.getPanel(panel.id)) {
          const radar = this.api.panels.find(
            (p) => this.getPanel(p.id)?.type === 'radar'
          )
          const strips = this.api.panels.find(
            (p) => this.getPanel(p.id)?.type === 'strips'
          )
          const reference =
            panel.type === 'communications'
              ? strips
              : panel.type === 'controls'
                ? radar
                : radar
          const position = reference
            ? {
                referencePanel: reference,
                direction: (panel.type === 'communications'
                  ? 'below'
                  : panel.type === 'controls'
                    ? 'below'
                    : 'right') as 'below' | 'within' | 'right',
              }
            : undefined
          this.api.addPanel({
            id: panel.id,
            component: 'panel',
            title: panel.title,
            params: { id: panel.id },
            position,
            initialWidth: panel.type === 'radar' ? 850 : 420,
            initialHeight: panel.type === 'controls' ? 260 : undefined,
            minimumWidth: 230,
            minimumHeight: 150,
            inactive: panel.type === 'controls',
          })
        }
      this.renderList()
    } finally {
      this.mutating = false
    }
    this.applyLayoutMode()
    this.scheduleSave()
  }
  private restoreDock(dock: unknown) {
    const value = dock as SerializedDockview
    if (
      !value ||
      !value.panels ||
      Object.values(value.panels).some(
        (p) =>
          p.contentComponent !== 'panel' ||
          !this.getPanel(p.id) ||
          this.getPanel(p.id)?.location !== this.token ||
          this.getPanel(p.id)?.hidden
      ) ||
      (value.popoutGroups?.length ?? 0) > 0 ||
      (value.floatingGroups?.length ?? 0) > 0
    )
      throw Error('Unsupported saved dock')
    this.api!.fromJSON(value)
  }
  private renderList() {
    const presence = [...this.store.peers.values()].map((p) => p.token).sort()
    const signature = JSON.stringify([
      this.store.layout.panels.map((p) => [
        p.id,
        p.title,
        p.location,
        p.hidden,
      ]),
      presence,
      this.store.isWriter,
    ])
    if (signature === this.lastList) return
    this.lastList = signature
    const nodes: HTMLElement[] = []
    for (const p of this.store.layout.panels) {
      const row = element('div', 'panel-list-row'),
        label = element('span', '', p.title)
      row.dataset.panelId = p.id
      const online = p.location === this.token || presence.includes(p.location)
      const state = p.hidden
        ? 'hidden'
        : p.location === this.token
          ? 'here'
          : online
            ? 'other window'
            : 'window unavailable'
      row.append(label, element('small', '', state))
      row.append(
        button(
          p.location === this.token
            ? p.hidden
              ? 'Show'
              : 'Focus'
            : 'Recover here',
          async () => {
            if (p.location !== this.token)
              await this.store.act({
                type: 'move',
                id: p.id,
                location: this.token,
              })
            else if (p.hidden)
              await this.store.act({ type: 'hide', id: p.id, hidden: false })
            this.api?.getPanel(p.id)?.api.setActive()
          },
          this.notice
        )
      )
      if (p.location !== this.token && !p.hidden)
        row.append(
          button('Reopen window', () => this.reopen(p.id), this.notice)
        )
      nodes.push(row)
    }
    nodes.push(
      element(
        'small',
        'ownership-note',
        this.store.isWriter
          ? 'Saving layout in this window'
          : 'Layout coordinated with another window'
      )
    )
    this.sidebar.replaceChildren(...nodes)
  }
  private scheduleSave() {
    if (this.disposed || this.mutating) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      if (!this.api || this.disposed || !this.api.panels.length) return
      const dock = this.api.toJSON()
      if (
        JSON.stringify(dock) ===
        JSON.stringify(this.store.layout.docks[this.token])
      )
        return
      void this.store
        .act({ type: 'dock', location: this.token, dock })
        .catch((e) => this.notice(String(e)))
    }, 150)
  }
  private async add(type: PanelType) {
    await this.store.act({
      type: 'add',
      panel: {
        id: crypto.randomUUID(),
        type,
        title: `${titles[type]}${this.store.layout.panels.some((p) => p.type === type) ? ' ' + (this.store.layout.panels.filter((p) => p.type === type).length + 1) : ''}`,
        location: this.token,
        hidden: false,
        settings: settings(),
      },
    })
  }
  move = (id: string, direction: 'right' | 'below' | 'tab') => {
    const panel = this.api?.getPanel(id),
      other = this.api?.panels.find((p) => p.id !== id)
    if (!panel || !other) {
      this.notice('Add another panel to change this arrangement.')
      return
    }
    panel.api.moveTo({
      group: other.group,
      position:
        direction === 'tab'
          ? 'center'
          : direction === 'below'
            ? 'bottom'
            : 'right',
    })
  }
  private address(token: string, panel?: string) {
    const url = new URL(location.href)
    url.search = ''
    url.searchParams.set('workspace', this.store.workspace)
    url.searchParams.set('window', token)
    if (panel) url.searchParams.set('panel', panel)
    return url
  }
  private openMain() {
    const popup = window.open(
      this.address('main').href,
      `atc-${this.store.workspace}-main`
    )
    if (!popup)
      this.notice('Popup blocked. Allow popups for this site and try again.')
    return popup
  }
  detach = (id: string) => {
    const panel = this.getPanel(id)
    if (!panel) return
    if ([...this.pending.values()].some((p) => p.panel === id)) {
      this.notice('This panel is already waiting for a window handoff.')
      return
    }
    const token = crypto.randomUUID()
    // Must occur in the original user gesture, before awaiting persistence or readiness.
    const popup = window.open(
      this.address(token, id).href,
      `atc-${this.store.workspace}-${token}`,
      'popup,width=1000,height=800'
    )
    if (!popup) {
      this.notice(
        'Popup blocked. Allow popups for this site, then try Detach again. The panel stays here.'
      )
      return
    }
    const timer = setTimeout(() => {
      this.pending.delete(token)
      this.notice(
        'The new window did not become ready. The panel stays here; close that window and retry.'
      )
    }, 12000)
    this.pending.set(token, {
      panel: id,
      epoch: this.store.layout.epoch,
      popup,
      timer,
    })
    this.notice('Waiting for the new window to connect…')
  }
  attach = (id: string) => {
    if (this.pending.has('main')) {
      this.notice(
        'Wait for the pending panel transfer before attaching another panel.'
      )
      return
    }
    const online = [...this.store.peers.values()].some(
      (p) => p.token === 'main'
    )
    const popup = online ? null : this.openMain()
    if (!online && !popup) return
    const timer = setTimeout(() => {
      this.pending.delete('main')
      this.notice(
        'Main workspace did not become ready. The panel stays here. Open the main workspace and retry.'
      )
    }, 12000)
    this.pending.set('main', {
      panel: id,
      epoch: this.store.layout.epoch,
      popup,
      timer,
    })
    this.store.post({ type: 'check-ready', target: 'main' })
  }
  private async transfer(id: string, token: string) {
    const definition = this.getPanel(id)
    if (
      !definition ||
      definition.location !== this.token ||
      definition.hidden
    ) {
      this.notice(
        'Panel placement changed before the handoff. Review the panel list and retry if needed.'
      )
      return
    }
    const renderer = this.renderers.get(id)
    renderer?.beginTransfer()
    try {
      await renderer?.flush()
      await this.store.act({ type: 'move', id, location: token })
    } catch (error) {
      renderer?.cancelTransfer()
      throw error
    }
    this.notice(
      token === 'main'
        ? 'Panel attached to the main workspace.'
        : 'Panel moved. You can move the new browser window to another screen.'
    )
  }
  private message(m: Record<string, unknown>) {
    if (
      m.type === 'check-ready' &&
      m.target === this.token &&
      this.api &&
      this.connection.state.synchronized
    )
      this.store.post({ type: 'ready' })
    else if (m.type === 'ready') {
      const pending = this.pending.get(String(m.token))
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(String(m.token))
        if (
          pending.epoch !== this.store.layout.epoch ||
          Number(m.epoch) !== this.store.layout.epoch
        ) {
          this.notice(
            'Workspace layout changed while opening the window. Review the panel list before retrying.'
          )
          return
        }
        void this.transfer(pending.panel, String(m.token)).catch((e) =>
          this.notice(String(e))
        )
      }
    } else if (
      m.type === 'hello' &&
      this.readySent &&
      this.connection.state.synchronized
    )
      this.store.post({ type: 'ready' })
  }
  private reopen(id: string) {
    const p = this.getPanel(id)
    if (!p) return
    const popup = window.open(
      this.address(p.location, id).href,
      `atc-${this.store.workspace}-${p.location}`,
      'popup,width=1000,height=800'
    )
    if (!popup)
      this.notice(
        'Popup blocked. Allow popups for this site, or choose Recover here.'
      )
  }
  private async resetLayout() {
    this.mutating = true
    try {
      this.api?.clear()
      this.restored = false
      await this.store.act({ type: 'reset' })
    } finally {
      this.mutating = false
    }
    this.reconcile()
    this.notice('Workspace layout reset. Simulation state is unchanged.')
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.saveTimer) clearTimeout(this.saveTimer)
    if (this.interval) clearInterval(this.interval)
    for (const p of this.pending.values()) clearTimeout(p.timer)
    this.pending.clear()
    for (const r of this.renderers.values()) r.saveOnClose()
    if (this.api?.panels.length)
      this.store.finish({
        type: 'dock',
        location: this.token,
        dock: this.api.toJSON(),
      })
    this.unsubscribe?.()
    clearTimeout(this.reconcileTimer)
    for (const d of this.listeners) d.dispose()
    document.body.classList.remove('layout-mode')
    this.api?.dispose()
    this.speech.dispose()
    this.routePreview.dispose()
    this.store.dispose()
  }
}
class PanelRendererProxy extends PanelRenderer {
  private id = ''
  constructor(private workspace: Workspace) {
    super(workspace)
  }
  override init(params: import('dockview').GroupPanelPartInitParameters) {
    this.id = params.api.id
    this.workspace.register(this.id, this)
    super.init(params)
  }
  override dispose() {
    this.workspace.unregister(this.id, this)
    super.dispose()
  }
}
