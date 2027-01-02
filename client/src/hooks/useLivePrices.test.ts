// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reconnectDelay, useLivePrices } from './useLivePrices'

// The polling fallback must never reach the network in tests
vi.mock('../lib/api', () => ({ fetchLastTradePrices: vi.fn().mockResolvedValue({}) }))

/** Stands in for the browser WebSocket: records every socket and lets a test open or drop it. */
class MockWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: MockWebSocket[] = []

  readyState = MockWebSocket.CONNECTING
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  sent: string[] = []

  constructor(public url: string) {
    MockWebSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.readyState = MockWebSocket.CLOSED
  }

  /** Simulate a successful connection. */
  open() {
    this.readyState = MockWebSocket.OPEN
    this.onopen?.()
  }
  /** Simulate a failed attempt or a dropped connection. */
  drop() {
    this.readyState = MockWebSocket.CLOSED
    this.onclose?.()
  }
}

const sockets = () => MockWebSocket.instances
const latest = () => sockets()[sockets().length - 1]

/** Drop the current socket, then check the next one is created after exactly `ms`, not a millisecond sooner. */
function dropAndExpectReconnectAfter(ms: number) {
  const before = sockets().length
  act(() => latest().drop())
  act(() => vi.advanceTimersByTime(ms - 1))
  expect(sockets().length).toBe(before)
  act(() => vi.advanceTimersByTime(1))
  expect(sockets().length).toBe(before + 1)
}

describe('reconnectDelay', () => {
  it('doubles from 1s and stops at 30s', () => {
    const noJitter = () => 1
    expect([0, 1, 2, 3, 4, 5, 6, 20].map((a) => reconnectDelay(a, noJitter))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000,
    ])
  })

  it('takes off at most 20% as jitter, and never exceeds the cap', () => {
    expect(reconnectDelay(0, () => 0)).toBe(800)
    expect(reconnectDelay(10, () => 0)).toBe(24000)
    for (let i = 0; i < 1000; i++) {
      const d = reconnectDelay(i % 12)
      const base = Math.min(1000 * 2 ** (i % 12), 30000)
      expect(d).toBeGreaterThanOrEqual(base * 0.8)
      expect(d).toBeLessThanOrEqual(base)
    }
  })
})

describe('useLivePrices reconnect backoff', () => {
  let unmount: () => void

  beforeEach(() => {
    MockWebSocket.instances = []
    vi.stubGlobal('WebSocket', MockWebSocket)
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1) // no jitter, so delays are exact
    ;({ unmount } = renderHook(() => useLivePrices({ tokenIds: ['token-a'] })))
    expect(sockets()).toHaveLength(1)
  })

  afterEach(() => {
    unmount()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('waits longer after each failed attempt', () => {
    for (const ms of [1000, 2000, 4000, 8000, 16000]) dropAndExpectReconnectAfter(ms)
  })

  it('stops growing at 30s', () => {
    for (const ms of [1000, 2000, 4000, 8000, 16000]) dropAndExpectReconnectAfter(ms)
    for (let i = 0; i < 3; i++) dropAndExpectReconnectAfter(30000)
  })

  it('starts again from 1s after a successful connection', () => {
    for (const ms of [1000, 2000, 4000]) dropAndExpectReconnectAfter(ms)
    act(() => latest().open())
    expect(latest().sent[0]).toContain('token-a') // subscribed on open
    dropAndExpectReconnectAfter(1000)
    dropAndExpectReconnectAfter(2000)
  })

  it('does not reconnect after unmount', () => {
    act(() => latest().drop())
    unmount()
    unmount = () => {}
    act(() => vi.advanceTimersByTime(60000))
    expect(sockets()).toHaveLength(1)
  })
})
