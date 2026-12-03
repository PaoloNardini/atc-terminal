/** Isolated browser coordination test with a deliberately small published-route fixture. */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'
process.env.APP_ENV = 'qa'
const require = createRequire(import.meta.url)
const { createApplication } = require('../dist/start.js')
const {
  makeScenarioGateway,
} = require('../dist/infrastructure/navdata/plainTextGateway/Scenario.js')
const {
  AtsRoute,
  Step,
  StepType,
  RouteType,
} = require('../dist/core/entities/AtsRoute.js')
const { Coordinate } = require('../dist/core/valueObjects/Coordinate.js')
const { Waypoint } = require('../dist/core/entities/Waypoint.js')
const app = createApplication({
  scenarioGateway: makeScenarioGateway(),
  random: () => 0.5,
})
let browser
try {
  const address = await app.listen(0)
  await app.useCases.loadScenario({
    context: app.context,
    useCases: app.useCases,
    name: 'ROME',
  })
  app.simulation.setPaused(true)
  const scenario = app.context.scenario,
    runway = scenario.runways[0]
  const position = new Coordinate(
    scenario.latitudeCenter,
    scenario.longitudeCenter
  )
  const route = Object.assign(new AtsRoute(), {
    icao: runway.icao,
    type: RouteType.STAR,
    name: 'FSMTEST',
    name2: 'ENTRY',
    runwayName: runway.name,
    legs: [
      Object.assign(new Step(), {
        identifier: 'FSMLIMIT',
        type: StepType.TF,
        coordinate: position,
      }),
    ],
  })
  scenario.atsRoutes.push(route)
  scenario.waypoints.FSMLIMIT = Object.assign(new Waypoint(), {
    name: 'FSMLIMIT',
    label: 'FSMLIMIT',
    latitude: position.getLatitude(),
    longitude: position.getLongitude(),
  })
  const plane = app.simulation.createPlane()
  plane.callsign = plane.completeCallsign = 'FSM100'
  plane.execute({
    type: 'flight',
    flight: {
      direction: 'arrival',
      origin: 'REMOTE',
      destination: runway.icao,
      route,
      runway,
      now: 0,
      groundDuration: 90,
      altitude: 4000,
      speed: 180,
      position,
      heading: 90,
      fallback: {
        fix: 'FSMLIMIT',
        coordinate: position,
        inbound: 90,
        altitude: 4000,
        direction: 'R',
        legMinutes: 1,
      },
    },
  })
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--no-sandbox', '--enable-unsafe-swiftshader'],
  })
  const context = await browser.newContext({
      viewport: { width: 1700, height: 1200 },
    }),
    errors = []
  context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)))
  const a = await context.newPage(),
    otherContext = await browser.newContext({
      viewport: { width: 1700, height: 1200 },
    }),
    b = await otherContext.newPage()
  otherContext.on('page', (p) =>
    p.on('pageerror', (e) => errors.push(e.message))
  )
  for (const page of [a, b]) {
    await page.goto(`http://127.0.0.1:${address.port}/?workspace=fsm-test`)
    await page.waitForFunction(
      () =>
        document.querySelector('#connection-status')?.textContent ===
        'Connected'
    )
    await page.locator(`.flight-strip[data-plane-id="${plane.id}"]`).click()
    await page.locator('.coordination-editor summary').click()
  }
  // Keep the second editor's displayed revision while the first window commits.
  await b.getByLabel('Handoff speed (kt)', { exact: true }).focus()
  await a.getByLabel('Handoff speed (kt)', { exact: true }).fill('190')
  await a.getByRole('button', { name: 'Coordinate and apply now' }).click()
  await a
    .locator('.coordination-editor [role="status"]')
    .filter({ hasText: 'success:' })
    .waitFor()
  assert.equal(plane.speed_target, 190)
  assert.equal(plane.control, 'enroute')
  assert.equal(plane.operations.clearance.revision, 2)
  await b.getByLabel('Handoff speed (kt)', { exact: true }).fill('200')
  await b.getByRole('button', { name: 'Coordinate and apply now' }).click()
  await b
    .locator('.coordination-editor [role="status"]')
    .filter({ hasText: 'error:' })
    .waitFor()
  assert.equal(plane.speed_target, 190)
  assert.equal(plane.operations.clearance.revision, 2)
  assert.deepEqual(errors, [])
  console.log(
    'FSM browser: shared strips, immediate background amendment, stale-window rejection, no page errors'
  )
} finally {
  await browser?.close()
  await app.close()
}
