const storage = require('./storage')
const { attemptDeliver } = require('./delivery')

const SCAN_INTERVAL_MS = parseInt(process.env.SET_INTERVAL_MS) || 1000
const CONCURRENCY = 3

let running = false
let inFlight = 0

async function scanAndDispatch() {
  if (inFlight >= CONCURRENCY) return
  const jobs = storage.listJobs({ status: 'pending' })
  const now = Date.now()
  const due = jobs.filter(j => !j.nextRetryAt || j.nextRetryAt <= now)
  const slots = CONCURRENCY - inFlight
  const picked = due.slice(0, slots)

  for (const job of picked) {
    inFlight++
    attemptDeliver(job.id)
      .then(result => {
        if (result.final) {
          console.log(`[worker] DEAD ${job.id} retries=${job.retryCount} err=${result.error}`)
        } else if (result.retryScheduled) {
          console.log(`[worker] RETRY ${job.id} err=${result.error}`)
        } else {
          console.log(`[worker] OK ${job.id} -> ${result.result.statusCode}`)
        }
      })
      .catch(err => {
        console.error(`[worker] error ${job.id}:`, err.message)
      })
      .finally(() => { inFlight-- })
  }
}

function start() {
  if (running) return
  running = true
  console.log(`[worker] started, interval=${SCAN_INTERVAL_MS}ms, concurrency=${CONCURRENCY}`)
  setInterval(scanAndDispatch, SCAN_INTERVAL_MS)
  scanAndDispatch()
}

module.exports = { start }
