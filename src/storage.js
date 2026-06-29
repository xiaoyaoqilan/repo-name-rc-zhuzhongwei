const fs = require('fs')
const path = require('path')

const DATA_DIR = process.env.RC_DATA_DIR || path.join(__dirname, '..', 'data')
const EVENTS_FILE = path.join(DATA_DIR, 'events.jsonl')
const STATE_FILE = path.join(DATA_DIR, 'state.json')

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true })
}

function appendEvent(record) {
  ensureDir()
  const line = JSON.stringify(record) + '\n'
  fs.appendFileSync(EVENTS_FILE, line, 'utf8')
}

function loadAll() {
  ensureDir()
  if (!fs.existsSync(EVENTS_FILE)) return []
  const raw = fs.readFileSync(EVENTS_FILE, 'utf8')
  if (!raw.trim()) return []
  const out = []
  raw.split('\n').forEach(line => {
    if (!line.trim()) return
    try { out.push(JSON.parse(line)) } catch (e) {}
  })
  return out
}

function loadState() {
  ensureDir()
  if (!fs.existsSync(STATE_FILE)) return {}
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
  } catch (e) {
    return {}
  }
}

function saveState(state) {
  ensureDir()
  const tmp = STATE_FILE + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  fs.renameSync(tmp, STATE_FILE)
}

function getJob(id) {
  const state = loadState()
  if (!state.jobs) return null
  const j = state.jobs[id]
  return j ? j : null
}

function upsertJob(job) {
  const state = loadState()
  if (!state.jobs) state.jobs = {}
  state.jobs[job.id] = job
  saveState(state)
  appendEvent({
    jobId: job.id,
    event: 'state_updated',
    status: job.status,
    retryCount: job.retryCount,
    nextRetryAt: job.nextRetryAt || null,
    ts: new Date().toISOString()
  })
  return job
}

function listJobs(filter) {
  const state = loadState()
  if (!state.jobs) return []
  const arr = Object.values(state.jobs)
  if (filter && filter.status) return arr.filter(j => j.status === filter.status)
  return arr
}

module.exports = {
  appendEvent,
  loadAll,
  loadState,
  saveState,
  getJob,
  upsertJob,
  listJobs
}
