import { describe, expect, it } from 'vitest'
import { CLOUD, MAC_LABELS, macIsFree, pickRunner } from '../../scripts/pick-runner.mjs'

const runner = (o: Record<string, unknown> = {}) => ({ name: 'mac-mcwl', status: 'online', busy: false, labels: [{ name: 'self-hosted' }, { name: 'my-mac' }], ...o })
const base = { USE_MAC_RUNNER: 'true', EVENT_NAME: 'push', REPO: 'o/r', HEAD_REPO: '', RUNNER_CHECK_TOKEN: 't' }
const free = () => ({ total_count: 1, runners: [runner()] })

describe('pick-runner', () => {
  it('uses the Mac when it is online and idle', () => {
    expect(pickRunner(base, free)).toEqual(MAC_LABELS)
  })
  it.each([
    ['busy', runner({ busy: true })],
    ['offline', runner({ status: 'offline' })],
    ['another label', runner({ labels: [{ name: 'self-hosted' }] })],
    ['no labels field', runner({ labels: undefined })]
  ])('falls back to the cloud when the runner is %s', (_n, r) => {
    expect(pickRunner(base, () => ({ runners: [r] }))).toBe(CLOUD)
  })
  it('uses the Mac if any of several runners fits', () => {
    expect(macIsFree({ runners: [runner({ busy: true }), runner()] })).toBe(true)
  })
  it.each([[null], [undefined], [{}], [{ runners: [] }], [{ runners: 'x' }], ['oops']])('empty or odd response %j means the cloud', (p) => {
    expect(pickRunner(base, () => p)).toBe(CLOUD)
  })
  it('an API error means the cloud', () => {
    expect(pickRunner(base, () => { throw new Error('403') })).toBe(CLOUD)
  })
  it('no secret, or the variable not true, means the cloud and the API is not called', () => {
    const boom = () => { throw new Error('must not be called') }
    expect(pickRunner({ ...base, RUNNER_CHECK_TOKEN: '' }, boom)).toBe(CLOUD)
    expect(pickRunner({ ...base, RUNNER_CHECK_TOKEN: undefined }, boom)).toBe(CLOUD)
    expect(pickRunner({ ...base, USE_MAC_RUNNER: 'false' }, boom)).toBe(CLOUD)
    expect(pickRunner({ ...base, USE_MAC_RUNNER: '' }, boom)).toBe(CLOUD)
  })
  it('a pull request from a fork means the cloud; one from this repository may use the Mac', () => {
    const boom = () => { throw new Error('must not be called') }
    expect(pickRunner({ ...base, EVENT_NAME: 'pull_request', HEAD_REPO: 'evil/r' }, boom)).toBe(CLOUD)
    expect(pickRunner({ ...base, EVENT_NAME: 'pull_request', HEAD_REPO: '' }, boom)).toBe(CLOUD)
    expect(pickRunner({ ...base, EVENT_NAME: 'pull_request', HEAD_REPO: 'o/r' }, free)).toEqual(MAC_LABELS)
  })
})
