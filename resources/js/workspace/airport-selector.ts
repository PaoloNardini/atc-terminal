import {
  AirportSearch,
  AirportPreview,
} from '../../../src/shared/airport-catalogue'

/** Catalogue reads are independent of simulation state. Loading remains an acknowledged shared command. */
export const mountAirportSelector = (
  container: HTMLElement,
  load: (icao: string) => Promise<void>,
  enabled: () => boolean
) => {
  const root = document.createElement('section')
  root.className = 'airport-selector'
  const heading = document.createElement('h3')
  heading.textContent = 'Select simulation airport'
  const search = document.createElement('input')
  search.type = 'search'
  search.placeholder = 'Search worldwide by ICAO, IATA or airport name'
  search.setAttribute('aria-label', 'Search worldwide airports')
  const status = document.createElement('p')
  status.setAttribute('role', 'status')
  const list = document.createElement('select')
  list.size = 7
  list.setAttribute('aria-label', 'Worldwide airports')
  const paging = document.createElement('div')
  paging.className = 'control-buttons'
  const previous = document.createElement('button')
  previous.type = 'button'
  previous.textContent = 'Previous airports'
  const next = document.createElement('button')
  next.type = 'button'
  next.textContent = 'Next airports'
  paging.append(previous, next)
  const preview = document.createElement('div')
  preview.className = 'airport-preview'
  const submit = document.createElement('button')
  submit.type = 'button'
  submit.textContent = 'Load selected airport'
  submit.disabled = true
  const consequence = document.createElement('p')
  consequence.textContent =
    'Loading replaces the shared simulation and clears its aircraft and schedule.'
  root.append(
    heading,
    search,
    status,
    list,
    paging,
    preview,
    consequence,
    submit
  )
  container.append(root)
  let offset = 0,
    controller: AbortController | undefined,
    previewController: AbortController | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    disposed = false,
    selected = '',
    loading = false
  const request = async (url: string, signal: AbortSignal) => {
    const response = await fetch(url, { signal })
    const body: unknown = await response.json()
    if (!response.ok)
      throw Error(
        body && typeof body === 'object' && 'error' in body
          ? String(body.error)
          : 'Airport database unavailable'
      )
    return body
  }
  const showPreview = async () => {
    previewController?.abort()
    previewController = new AbortController()
    const signal = previewController.signal
    selected = ''
    submit.disabled = true
    preview.replaceChildren()
    if (!list.value) return
    try {
      const data = await request(
        `/api/airports/${encodeURIComponent(list.value)}`,
        signal
      )
      if (signal.aborted || disposed) return
      if (!AirportPreview.is(data)) throw Error('Invalid airport preview')
      selected = data.airport.icao
      const summary = document.createElement('p')
      summary.textContent = `${data.airport.icao} — ${data.airport.name} · AIRAC ${data.cycle}\nRunways: ${data.runways.join(', ') || 'None published'}\n${data.procedures.length} published procedures (all transitions included)`
      const details = document.createElement('details'),
        label = document.createElement('summary')
      label.textContent = 'Published procedures'
      details.append(label)
      const items = document.createElement('ul')
      for (const procedure of data.procedures) {
        const item = document.createElement('li')
        item.textContent = `${procedure.type} ${procedure.name} · ${procedure.variants} source segments`
        items.append(item)
      }
      details.append(items)
      preview.append(summary, details)
      submit.disabled = !enabled()
    } catch (error) {
      if (!signal.aborted && !disposed) status.textContent = String(error)
    }
  }
  const find = async () => {
    controller?.abort()
    previewController?.abort()
    controller = new AbortController()
    const signal = controller.signal
    selected = ''
    submit.disabled = true
    status.textContent = 'Searching airports…'
    list.replaceChildren()
    preview.replaceChildren()
    previous.disabled = next.disabled = true
    try {
      const data = await request(
        `/api/airports?q=${encodeURIComponent(search.value)}&offset=${offset}`,
        signal
      )
      if (signal.aborted || disposed) return
      if (!AirportSearch.is(data)) throw Error('Invalid airport catalogue')
      for (const airport of data.airports) {
        const option = document.createElement('option')
        option.value = airport.icao
        option.textContent = `${airport.icao}${airport.iata ? ` / ${airport.iata}` : ''} — ${airport.name}`
        list.append(option)
      }
      list.selectedIndex = -1
      status.textContent = `${data.total.toLocaleString()} airports · AIRAC ${data.cycle}${data.total ? ` · ${offset + 1}–${offset + data.airports.length}` : ''}`
      previous.disabled = offset === 0
      next.disabled = offset + data.airports.length >= data.total
    } catch (error) {
      if (!signal.aborted && !disposed) status.textContent = String(error)
    }
  }
  search.addEventListener('input', () => {
    clearTimeout(timer)
    controller?.abort()
    previewController?.abort()
    selected = ''
    submit.disabled = true
    timer = setTimeout(() => {
      offset = 0
      void find()
    }, 250)
  })
  list.addEventListener('change', () => void showPreview())
  previous.addEventListener('click', () => {
    offset = Math.max(0, offset - 50)
    void find()
  })
  next.addEventListener('click', () => {
    offset += 50
    void find()
  })
  submit.addEventListener('click', () => {
    if (!selected || loading || !enabled()) return
    loading = true
    submit.disabled = true
    void load(selected)
      .catch((error) => {
        status.textContent = String(error)
      })
      .finally(() => {
        loading = false
        submit.disabled = !selected || !enabled()
      })
  })
  void find()
  return {
    refresh: () => {
      submit.disabled = loading || !selected || !enabled()
    },
    dispose: () => {
      disposed = true
      clearTimeout(timer)
      controller?.abort()
      previewController?.abort()
      root.remove()
    },
  }
}
