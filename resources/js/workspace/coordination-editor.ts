import type { Connection } from '../socket'
import { SocketMsgType } from '../../../src/core/entities/SocketMsgType'
import type { PlaneSnapshot } from '../../../src/shared/protocol'
export const mountCoordinationEditor = (
  host: HTMLElement,
  connection: Connection
) => {
  const details = document.createElement('details'),
    summary = document.createElement('summary')
  summary.textContent = 'Coordinate selected background flight'
  details.className = 'coordination-editor'
  const plan = document.createElement('p')
  details.append(summary, plan)
  const form = document.createElement('form'),
    status = document.createElement('p')
  status.setAttribute('role', 'status')
  const route = document.createElement('select')
  route.setAttribute('aria-label', 'Coordinated procedure variant')
  const fields = new Map<string, HTMLInputElement>()
  for (const [name, label] of [
    ['runway', 'Runway'],
    ['fix', 'Handoff fix'],
    ['altitude', 'Handoff altitude (feet)'],
    ['speed', 'Handoff speed (kt)'],
    ['holdFix', 'Pre-cleared holding fix'],
    ['holdInbound', 'Holding inbound course'],
    ['holdAltitude', 'Holding altitude (feet)'],
    ['holdMinutes', 'Holding leg minutes'],
    ['holdNm', 'Holding leg nautical miles'],
  ]) {
    const row = document.createElement('label')
    row.textContent = label
    const input = document.createElement('input')
    input.setAttribute('aria-label', label)
    fields.set(name, input)
    row.append(input)
    form.append(row)
  }
  const direction = document.createElement('select')
  direction.setAttribute('aria-label', 'Holding turn')
  for (const d of ['R', 'L']) {
    const o = document.createElement('option')
    o.value = d
    o.textContent = d === 'R' ? 'Right holding turns' : 'Left holding turns'
    direction.append(o)
  }
  const apply = document.createElement('button')
  apply.type = 'submit'
  apply.textContent = 'Coordinate and apply now'
  form.prepend(route)
  form.append(direction, apply, status)
  details.append(form)
  host.append(details)
  let selected: PlaneSnapshot | undefined,
    revision = -1,
    selectedId = '',
    pending = false
  const value = (key: string) => fields.get(key)!.value.trim().toUpperCase()
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    if (!selected || !selected.operations || pending) return
    const hasHold = value('holdFix') !== ''
    if (
      hasHold &&
      (['holdInbound', 'holdAltitude'].some((k) => !value(k)) ||
        !(Number(value('holdMinutes')) > 0 || Number(value('holdNm')) > 0))
    ) {
      status.textContent = 'Complete all holding fields'
      return
    }
    const payload = {
      type: 'COORDINATE',
      requestId: crypto.randomUUID(),
      planeId: selected.id,
      generation: connection.state.generation,
      expectedRevision: revision,
      routeKey: route.value || undefined,
      runway: value('runway') || undefined,
      fix: value('fix') || undefined,
      altitude: value('altitude') ? Number(value('altitude')) : undefined,
      speed: value('speed') ? Number(value('speed')) : undefined,
      hold: hasHold
        ? {
            fix: value('holdFix'),
            inbound: Number(value('holdInbound')),
            altitude: Number(value('holdAltitude')),
            legMinutes: value('holdMinutes')
              ? Number(value('holdMinutes'))
              : undefined,
            legNm: value('holdNm') ? Number(value('holdNm')) : undefined,
            direction: direction.value,
          }
        : undefined,
    }
    pending = true
    apply.disabled = true
    void connection
      .sendMessage(SocketMsgType.MSG_GENERAL, payload)
      .then((result) => {
        status.textContent = `${result.status}: ${result.message}`
      })
      .finally(() => {
        pending = false
        apply.disabled = false
      })
  })
  return {
    update: (plane: PlaneSnapshot | undefined) => {
      selected = plane
      details.hidden = !plane || plane.control === 'local'
      if (!plane?.operations) return
      plan.textContent = `IFR plan r${plane.operations.plan?.revision ?? 0}: ${plane.operations.plan?.segments.join(' → ') ?? 'Unresolved'} · ${plane.operations.plan?.complete ? 'resolved' : 'incomplete'} · next ${plane.operations.nextFix ?? '—'} · limit ${plane.operations.limit ?? '—'}`
      if (
        !form.contains(document.activeElement) &&
        !pending &&
        (selectedId !== plane.id || revision !== plane.operations.revision)
      ) {
        selectedId = plane.id
        revision = plane.operations.revision
        const old = route.value
        route.replaceChildren(new Option('Keep current procedure', ''))
        for (const r of connection.state.scenario?.atsRoutes.filter(
          (r) =>
            r.type ===
            (plane.schedule?.direction === 'departure' ? 'SID' : 'STAR')
        ) ?? [])
          route.append(
            new Option(
              `${r.name} · ${r.name2}`,
              [r.icao, r.type, r.name, r.name2, r.type_number].join('/')
            )
          )
        route.value = old
        fields.get('runway')!.value = plane.runway ?? ''
        fields.get('altitude')!.value = String(plane.operations.altitude ?? '')
        fields.get('speed')!.value = String(
          plane.operations.handoffSpeed ?? plane.operations.speed ?? ''
        )
        fields.get('fix')!.value = plane.operations.handoffFix ?? ''
        const h = plane.operations.holdAuthority
        fields.get('holdFix')!.value = h?.fix ?? ''
        fields.get('holdInbound')!.value = String(h?.inbound ?? '')
        fields.get('holdAltitude')!.value = String(h?.altitude ?? '')
        fields.get('holdMinutes')!.value = String(h?.legMinutes ?? '')
        fields.get('holdNm')!.value = String(h?.legNm ?? '')
        direction.value = h?.direction ?? 'R'
      }
      apply.disabled = pending || !connection.state.synchronized
    },
  }
}
