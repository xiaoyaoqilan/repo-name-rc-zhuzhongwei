const fs = require('fs')
const path = require('path')
const os = require('os')

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rc_test_'))
process.env.RC_DATA_DIR = tmpDir

const storage = require('../src/storage')
const delivery = require('../src/delivery')

const INITIAL_COUNT = Object.keys(storage.loadState().jobs || {}).length

let passed = 0
let failed = 0
const results = []

function assert(name, cond, info) {
  if (cond) {
    passed++
    results.push({ name, status: 'PASS' })
    console.log(`  ✓ ${name}`)
  } else {
    failed++
    results.push({ name, status: 'FAIL', info })
    console.log(`  ✗ ${name}  ${info ? '| ' + JSON.stringify(info).slice(0, 200) : ''}`)
  }
}

function cleanup() {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch (e) {}
}

console.log('== Unit Tests ==')

console.log('-- storage: upsert + get')
const job1 = { id: 'j1', status: 'pending', retryCount: 0, nextRetryAt: Date.now() }
storage.upsertJob(job1)
const back = storage.getJob('j1')
assert('job persisted', back && back.id === 'j1' && back.status === 'pending', back)

const job2 = { ...job1, status: 'succeeded' }
storage.upsertJob(job2)
const back2 = storage.getJob('j1')
assert('job updated (atomic replace)', back2.status === 'succeeded', back2)

console.log('-- storage: listJobs filter')
storage.upsertJob({ id: 'j2', status: 'pending', retryCount: 1, nextRetryAt: Date.now() })
storage.upsertJob({ id: 'j3', status: 'dead', retryCount: 5, nextRetryAt: null })
const all = storage.listJobs()
assert('list all', all.length >= 3, { got: all.length })
const pending = storage.listJobs({ status: 'pending' })
assert('filter pending', pending.every(j => j.status === 'pending'), pending.map(j => j.status))
const dead = storage.listJobs({ status: 'dead' })
assert('filter dead', dead.length >= 1 && dead[0].id === 'j3')

console.log('-- storage: events.jsonl exists after upsert')
const state = storage.loadState()
assert('state.json has jobs key', state.jobs && Object.keys(state.jobs).length >= 3)

console.log('-- storage: unknown id returns null')
const nf = storage.getJob('no_such_job_xyz')
assert('get unknown returns null', nf === null, nf)

console.log('-- delivery: retry backoff math')
const t0 = Date.now()
const d0 = delivery.computeNextRetry(0)
assert('retryCount=0 -> ~2s delay', d0 >= t0 + 1500 && d0 <= t0 + 2500, { t0, d0 })
const d3 = delivery.computeNextRetry(3)
assert('retryCount=3 -> ~16s delay', d3 >= t0 + 14000 && d3 <= t0 + 18000, { t0, d3 })
const d10 = delivery.computeNextRetry(10)
const cap = 5 * 60 * 1000
assert('delay capped at 5min', d10 <= t0 + cap + 1000, { t0, d10 })

console.log('-- delivery: MAX_RETRIES constant')
assert('MAX_RETRIES = 5', delivery.MAX_RETRIES === 5, delivery.MAX_RETRIES)

console.log('-- delivery: createJob returns valid job')
const j = delivery.createJob({ targetUrl: 'https://example.com/api', body: { a: 1 }, businessId: 'b1' })
assert('createJob has id', /^nj_/.test(j.id), j.id)
assert('createJob status=pending', j.status === 'pending', j.status)
assert('createJob preserves body', j.body && j.body.a === 1)
assert('createJob default method POST', j.method === 'POST', j.method)

console.log('-- delivery: markRetryNow reschedules')
storage.upsertJob({ id: 'j_retry', status: 'dead', retryCount: 5, nextRetryAt: null })
const r = delivery.markRetryNow('j_retry')
assert('markRetryNow sets nextRetryAt', r && r.nextRetryAt && r.nextRetryAt > Date.now() - 1000, r)
assert('markRetryNow sets status pending', r && r.status === 'pending', r && r.status)

console.log('-- delivery: unknown id markRetryNow returns null')
const rn = delivery.markRetryNow('nope_xyz_123')
assert('markRetryNow unknown returns null', rn === null, rn)

console.log('\n' + '='.repeat(40))
console.log(`Result: ${passed} passed, ${failed} failed`)
if (failed > 0) {
  console.log('\nFailed tests:')
  results.filter(r => r.status === 'FAIL').forEach(r => console.log(`  - ${r.name}`))
}

cleanup()
process.exit(failed > 0 ? 1 : 0)
