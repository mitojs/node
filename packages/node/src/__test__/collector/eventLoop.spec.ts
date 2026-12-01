import { describe, expect, it } from 'vitest'
import { EventLoopDelayCollector } from '../../collector/event-loop'
import { EventLoopDelaySubject } from '../../subjects/event-loop'

describe('EventLoopDelayCollector & EventLoopDelaySubject', () => {
	it('collects non-negative event loop delay percentiles in milliseconds and disables cleanly on destroy', async () => {
		const collector = new EventLoopDelayCollector({ resolution: 10 })
		await new Promise((resolve) => setTimeout(resolve, 40))
		const data = collector.get()
		expect(Number.isFinite(data.p50)).toBe(true)
		expect(Number.isFinite(data.p95)).toBe(true)
		expect(Number.isFinite(data.p99)).toBe(true)
		expect(Number.isFinite(data.max)).toBe(true)
		expect(data.p99).toBeGreaterThanOrEqual(0)
		expect(data.max).toBeGreaterThanOrEqual(data.p99)
		collector.destroy()
	})

	it('emits periodic event loop delay metrics through EventLoopDelaySubject and stops after unsubscribe', async () => {
		const subject = new EventLoopDelaySubject({ interval: 30 })
		const received: Array<{ p99: number }> = []
		const sub = subject.subscribe((sample) => received.push(sample))
		subject.start()
		await new Promise((resolve) => setTimeout(resolve, 90))
		sub.unsubscribe()
		const countAtStop = received.length
		expect(countAtStop).toBeGreaterThanOrEqual(1)
		await new Promise((resolve) => setTimeout(resolve, 70))
		expect(received.length).toBe(countAtStop)
	})
})
