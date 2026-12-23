import { Worker } from 'node:worker_threads'
import { describe, expect, it } from 'vitest'
import { waitForSignal } from './postgres.js'

const STALE_WAKE_UP = `
  const { workerData } = require('node:worker_threads')
  const { flag, answers } = workerData
  while (Atomics.notify(flag, 0) === 0) {}
  if (answers) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    Atomics.store(flag, 0, 1)
    Atomics.notify(flag, 0)
  }
`

function waitThroughStaleWakeUp(answers: boolean, timeoutMs: number): { signaled: boolean; value: number } {
  const flag = new Int32Array(new SharedArrayBuffer(4))
  const worker = new Worker(STALE_WAKE_UP, { eval: true, workerData: { flag, answers } })
  try {
    return { signaled: waitForSignal(flag, timeoutMs), value: Atomics.load(flag, 0) }
  } finally {
    void worker.terminate()
  }
}

describe('waitForSignal', () => {
  it('keeps waiting when a late wake-up of the previous call arrives before the answer', () => {
    expect(waitThroughStaleWakeUp(true, 5_000)).toEqual({ signaled: true, value: 1 })
  })

  it('still times out when the only wake-up is a late one', () => {
    expect(waitThroughStaleWakeUp(false, 500)).toEqual({ signaled: false, value: 0 })
  })

  it('returns at once when the answer is already there', () => {
    expect(waitForSignal(new Int32Array(new SharedArrayBuffer(4)).fill(1), 0)).toBe(true)
  })
})
