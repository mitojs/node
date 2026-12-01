import { describe, expect, it, vi } from 'vitest'
import { watchPlugin } from '../../plugins/watch.js'

describe('watch plugin', () => {
	it('streams bounded NDJSON samples in --json mode using Agent summary and rejects invalid interval/count', async () => {
		const badInterval = await watchPlugin.execute(
			{ pid: process.pid, port: 9229, json: true, output: () => {} },
			{ interval: '50' }
		)
		expect(badInterval.success).toBe(false)
		expect(badInterval.errorCode).toBe('INVALID_ARGUMENT')

		const lines: string[] = []
		const now = Date.now()
		const agentClient = {
			getProcessInfo: vi.fn(async () => ({
				metrics: {
					cpu: { load: 22.5, useLoad: 18.0 },
					memory: { memory: { rss: 50_000_000, heapUsed: 15_000_000, heapTotal: 30_000_000 } },
					errors: [],
					timers: [],
					event_loop: { p99: 3.1 },
				},
				registeredSubjects: ['CPU', 'Memory', 'JSError', 'Timeout', 'EventLoopDelay'],
				updatedAt: { CPU: now, Memory: now, JSError: now, Timeout: now, EventLoopDelay: now },
				intervals: { CPU: 1000, Memory: 1000 },
				truncated: { errors: 0, timers: 0 },
				counts: { errors: 0, timers: 5 },
			})),
		}

		const result = await watchPlugin.execute(
			{ pid: process.pid, port: 9229, json: true, agentClient: agentClient as any, output: () => {} },
			{ interval: '200', count: '2', _write: (chunk: string) => lines.push(chunk) }
		)
		expect(result.success).toBe(true)
		expect(result.data.streamed).toBe(true)
		expect(result.data.samples).toHaveLength(2)
		expect(lines).toHaveLength(2)
		const parsed = JSON.parse(lines[0].trim())
		expect(parsed).toMatchObject({
			pid: process.pid,
			source: 'agent',
			cpuPercent: 22.5,
			rss: 50_000_000,
			timers: 5,
			eventLoopP99: 3.1,
		})
	})
})
