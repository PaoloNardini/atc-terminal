/** Run after build:server; checks bundled geometry and executable leg coverage, without a server. */
import { createRequire } from 'node:module'
import { writeFile } from 'node:fs/promises'
const require = createRequire(import.meta.url)
const {
  makeScenarioGateway,
} = require('../dist/infrastructure/navdata/plainTextGateway/Scenario')
const { approachAvailability } = require('../dist/core/navigation/approach')
const scenario = await makeScenarioGateway().loadScenarioByName('ROME')
const report = {
  cycle: '1712',
  scenario: 'ROME',
  approaches: approachAvailability(scenario),
}
if (process.argv[2])
  await writeFile(process.argv[2], JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify(report, null, 2))
