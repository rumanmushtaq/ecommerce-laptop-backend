/**
 * NestJS 12 ships as ES modules. Node 24 can require() them natively, but inside Jest that
 * only works when Node runs with --experimental-vm-modules. The package scripts call plain
 * `jest`, so when the flag is missing we re-run the same Jest command once with it set.
 */
const vm = require('node:vm')

if (typeof vm.SyntheticModule !== 'function' && !process.env.NOCTIS_JEST_REEXEC) {
  const { spawnSync } = require('node:child_process')
  const nodeOptions = [process.env.NODE_OPTIONS, '--experimental-vm-modules', '--disable-warning=ExperimentalWarning']
    .filter(Boolean)
    .join(' ')
  const result = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: 'inherit',
    env: { ...process.env, NODE_OPTIONS: nodeOptions, NOCTIS_JEST_REEXEC: '1' },
  })
  process.exit(result.status ?? 1)
}
