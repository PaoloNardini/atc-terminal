/** Read-only local database audit and isolated browser test; never connects to a user server. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'
process.env.APP_ENV = 'qa'
const require = createRequire(import.meta.url)
const { createApplication } = require('../dist/start.js')
const { prepareProcedure } = require('../dist/core/navigation/guidance.js')
const {
  makeScenarioGateway,
} = require('../dist/infrastructure/navdata/sqlLiteGateway/Scenario.js')
const gateway = makeScenarioGateway(process.env.SQLITE_DB_PATH)
const audits = []
let app, browser
try {
  for (const icao of ['EGLL', 'KJFK', 'RJTT', 'YSSY', 'NZAA', 'NSTU', 'NZSP']) {
    const started = Date.now(),
      scenario = await gateway.loadScenarioByAirportCode(icao)
    assert.equal(scenario.airports.length, 1)
    assert.equal(scenario.name, icao)
    for (const route of scenario.atsRoutes.filter((r) => r.type !== 'ATS'))
      prepareProcedure(route, scenario.waypoints)
    audits.push({
      icao,
      runways: scenario.runways.length,
      procedureVariants: scenario.atsRoutes.filter((r) => r.type !== 'ATS')
        .length,
      milliseconds: Date.now() - started,
    })
  }
  await gateway.close()
  app = createApplication({ random: () => 0.5 })
  const address = await app.listen(0),
    origin = `http://127.0.0.1:${address.port}`
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  })
  const context = await browser.newContext({
    viewport: { width: 1700, height: 1200 },
  })
  const errors = []
  context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
  const page = await context.newPage()
  await page.goto(origin)
  await page.waitForFunction(
    () =>
      document.getElementById('connection-status')?.textContent === 'Connected'
  )
  assert.equal(app.context.scenario.name, '')
  const controls = page.locator('section[data-panel-id="controls-main"]')
  const search = controls.getByRole('searchbox', {
    name: 'Search worldwide airports',
  })
  await search.fill('EGLL')
  const airports = controls.getByRole('listbox', { name: 'Worldwide airports' })
  await airports.locator('option[value="EGLL"]').waitFor()
  await airports.selectOption('EGLL')
  await controls
    .getByText(/published procedures \(all transitions included\)/)
    .waitFor()
  await controls
    .getByRole('button', { name: 'Load selected airport', exact: true })
    .click()
  await page.waitForFunction(() =>
    document
      .querySelector('.scenario-label')
      ?.textContent.includes('Airport: EGLL')
  )
  assert.equal(app.context.scenario.airports[0].icao, 'EGLL')
  assert.equal(app.context.scenario.runways.length, 4)
  const generation = app.context.generation
  const before = await (await fetch(`${origin}/api/airports/KJFK`)).json()
  assert.equal(before.airport.icao, 'KJFK')
  assert.equal(app.context.generation, generation)
  const second = await context.newPage()
  await second.goto(`${origin}/?workspace=second-${Date.now()}`)
  await second.waitForFunction(() =>
    document
      .querySelector('.scenario-label')
      ?.textContent.includes('Airport: EGLL')
  )
  await search.fill('YSSY')
  await airports.locator('option[value="YSSY"]').waitFor()
  await airports.selectOption('YSSY')
  await controls
    .getByRole('button', { name: 'Load selected airport', exact: true })
    .click()
  await page.waitForFunction(() =>
    document
      .querySelector('.scenario-label')
      ?.textContent.includes('Airport: YSSY')
  )
  await second.waitForFunction(() =>
    document
      .querySelector('.scenario-label')
      ?.textContent.includes('Airport: YSSY')
  )
  assert.equal(app.context.scenario.latitudeCenter, -33.946)
  const old = app.context.scenario
  await assert.rejects(
    app.useCases.loadScenario({
      context: app.context,
      useCases: app.useCases,
      name: 'ZZZZ',
    })
  )
  assert.equal(app.context.scenario, old)
  await page.reload()
  await page.waitForFunction(() =>
    document
      .querySelector('.scenario-label')
      ?.textContent.includes('Airport: YSSY')
  )
  assert.equal(app.context.scenario, old)
  await controls
    .getByRole('button', { name: 'Start/Reset simulation', exact: true })
    .click()
  await page.waitForFunction(() =>
    document
      .querySelector('section[data-panel-id="controls-main"] .command-result')
      ?.textContent.startsWith('success:')
  )
  assert.equal(app.context.traffic.running, true)
  assert.ok(app.context.traffic.flights.length > 0)
  assert.deepEqual(errors, [])
  console.log(
    JSON.stringify(
      {
        audits,
        browser: [
          'empty startup',
          'worldwide search and preview',
          'airport loading',
          'preview read-only',
          'shared replacement',
          'southern centre',
          'failed-load atomicity',
          'reload',
          'database-derived scheduled traffic',
        ],
      },
      null,
      2
    )
  )
} finally {
  await gateway.close()
  await browser?.close()
  await app?.close()
}
