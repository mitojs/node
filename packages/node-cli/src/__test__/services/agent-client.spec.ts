import { createServer, type Server } from 'node:http'
import { getHeapSpaceStatistics, getHeapStatistics } from 'node:v8'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentClient } from '../../services/agent-client.js'

const servers: Server[] = []
afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
})
const identity = { name: 'mitojs-agent', version: '0.1.0', protocol_version: 1, status: 'running', pid: process.pid }
const snapshot = {
	cpu: { load: 25.5, useLoad: 18.3 },
	memory: {
		heapInfo: getHeapStatistics(),
		heapSpaces: getHeapSpaceStatistics(),
		memory: { rss: 50000000, heapTotal: 20000000, heapUsed: 15000000, external: 1000, arrayBuffers: 500 },
	},
	errors: [],
	timers: [],
	last_updated: 1700000000000,
}
async function startAgent(metricsPayload: unknown = { success: false, data: null }) {
	const server = createServer((req, res) => {
		res.setHeader('content-type', 'application/json')
		res.end(JSON.stringify(req.url === '/info' ? identity : metricsPayload))
	})
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	servers.push(server)
	return { server, port: (server.address() as { port: number }).port }
}
async function unusedPort() {
	const server = createServer()
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
	const port = (server.address() as { port: number }).port
	await new Promise<void>((resolve) => server.close(() => resolve()))
	return port
}

describe('Agent HTTP client', () => {
	it('recognizes a running protocol 1 Agent identity', async () => {
		const { port } = await startAgent()
		expect(await new AgentClient(port).isAvailable()).toBe(true)
	})
	it('reports an unavailable service on a closed local port', async () => {
		expect(await new AgentClient(await unusedPort()).isAvailable()).toBe(false)
	})
	it('returns the actual nested metric payload for a registered process', async () => {
		const { port } = await startAgent({
			success: true,
			data: snapshot,
			registered_subjects: ['CPU', 'Memory'],
			updated_at: { CPU: 1700000000000, Memory: 1700000000000 },
			intervals: { CPU: 1000, Memory: 5000 },
			truncated: { errors: 0, timers: 0 },
		})
		const client = new AgentClient(port)
		expect(await client.isAvailable()).toBe(true)
		expect(await client.getMetrics(12345)).toEqual(snapshot)
	})
	it('preserves registration, per-subject timestamps, intervals and truncation metadata', async () => {
		const { port } = await startAgent({
			success: true,
			data: snapshot,
			registered_subjects: ['CPU', 'Memory'],
			updated_at: { CPU: 1700000000000, Memory: 1700000000123 },
			intervals: { CPU: 1000, Memory: 5000 },
			truncated: { errors: 5, timers: 10 },
		})
		expect(await new AgentClient(port).getProcessInfo(12345)).toEqual({
			metrics: snapshot,
			registeredSubjects: ['CPU', 'Memory'],
			updatedAt: { CPU: 1700000000000, Memory: 1700000000123 },
			intervals: { CPU: 1000, Memory: 5000 },
			truncated: { errors: 5, timers: 10 },
		})
	})
	it('returns null when the Agent does not know the requested process', async () => {
		const { port } = await startAgent({ success: false, data: null, error: 'Process not found' })
		expect(await new AgentClient(port).getMetrics(99999)).toBeNull()
	})
	it('returns null for metrics when the Agent is unavailable', async () => {
		expect(await new AgentClient(await unusedPort()).getMetrics(12345)).toBeNull()
	})

	it('caches verified /info identity across consecutive checks and supports summary, series and processes endpoints', async () => {
		let infoCalls = 0
		const seenUrls: string[] = []
		const server = createServer((req, res) => {
			seenUrls.push(req.url ?? '')
			res.setHeader('content-type', 'application/json')
			if (req.url === '/info') {
				infoCalls++
				res.end(JSON.stringify(identity))
				return
			}
			if (req.url === '/processes') {
				res.end(
					JSON.stringify({
						success: true,
						processes: [
							{
								pid: 123,
								registered_subjects: ['CPU', 'Memory'],
								intervals: { CPU: 1000, Memory: 1000 },
								updated_at: { CPU: 1700000000000 },
								latest_heartbeat_time: 1700000000,
								latest: { cpu_load: 15.5, rss: 42_000_000, error_count: 0, timer_count: 2 },
							},
						],
					})
				)
				return
			}
			if (req.url === '/metrics/123?summary=true') {
				res.end(
					JSON.stringify({
						success: true,
						data: { ...snapshot, timers: [] },
						registered_subjects: ['CPU', 'Memory', 'Timeout'],
						updated_at: { CPU: 1700000000000, Memory: 1700000000000 },
						intervals: { CPU: 1000, Memory: 1000 },
						truncated: { errors: 0, timers: 0 },
						counts: { errors: 3, timers: 42 },
					})
				)
				return
			}
			if (req.url?.startsWith('/metrics/123/series')) {
				res.end(
					JSON.stringify({
						success: true,
						pid: 123,
						server_time_ms: 1700000005000,
						registered_subjects: ['CPU', 'Memory'],
						updated_at: { CPU: 1700000004000 },
						intervals: { CPU: 1000, Memory: 1000 },
						cpu: [{ at: 1700000004000, load: 25.5, use_load: 20.0 }],
						memory: [{ at: 1700000004000, rss: 50000000, heap_used: 15000000, heap_total: 20000000 }],
						event_loop: [],
					})
				)
				return
			}
			res.statusCode = 404
			res.end(JSON.stringify({ success: false }))
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		servers.push(server)
		const port = (server.address() as { port: number }).port
		const client = new AgentClient(port)

		expect(await client.isAvailable()).toBe(true)
		expect(await client.isAvailable()).toBe(true)
		expect(infoCalls).toBe(1)

		const processes = await client.listProcesses()
		expect(processes).toHaveLength(1)
		expect(processes?.[0].pid).toBe(123)

		const summary = await client.getProcessInfo(123, { summary: true })
		expect(summary?.counts).toEqual({ errors: 3, timers: 42 })
		expect(seenUrls).toContain('/metrics/123?summary=true')

		const series = await client.getSeries(123, { windowMs: 60000, since: 1700000000000 })
		expect(series?.cpu).toHaveLength(1)
		expect(series?.cpu[0].use_load).toBe(20.0)
		expect(seenUrls).toContain('/metrics/123/series?window_ms=60000&since=1700000000000')

		// 老版 Agent 不支持 /series 时返回 404，应平稳降级返回 null
		expect(await client.getSeries(999)).toBeNull()
	})

	it('captures Agent version from /info and SDK version from /metrics/:pid', async () => {
		const { port } = await startAgent({
			success: true,
			data: snapshot,
			registered_subjects: ['CPU', 'Memory'],
			updated_at: { CPU: 1700000000000, Memory: 1700000000000 },
			intervals: { CPU: 1000, Memory: 5000 },
			truncated: { errors: 0, timers: 0 },
			sdk_version: '0.0.2-beta.0',
		})
		const client = new AgentClient(port)
		expect(await client.isAvailable()).toBe(true)
		expect(client.getAgentVersion()).toBe('0.1.0')
		const info = await client.getProcessInfo(12345)
		expect(info?.agentVersion).toBe('0.1.0')
		expect(info?.sdkVersion).toBe('0.0.2-beta.0')
	})
})
