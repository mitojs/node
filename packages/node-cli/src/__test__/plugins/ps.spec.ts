import { describe, expect, it, vi } from 'vitest'
import { psPlugin } from '../../plugins/ps.js'

describe('ps plugin', () => {
	it('merges OS Node.js processes with Agent registered summaries and sorts SDK processes first', async () => {
		const result = await psPlugin.execute(
			{
				pid: 0,
				port: 9229,
				json: true,
				output: () => {},
				agentClient: {
					listProcesses: vi.fn(async () => [
						{
							pid: 2002,
							registered_subjects: ['CPU', 'Memory', 'JSError', 'Timeout'],
							intervals: { CPU: 1000 },
							updated_at: { CPU: 1700000000000 },
							latest_heartbeat_time: 1700000000,
							latest: { cpu_load: 18.4, rss: 64_000_000, heap_used: 20_000_000, error_count: 1, timer_count: 8 },
						},
					]),
				} as any,
			},
			{
				_discover: () => [
					{ pid: 1001, ppid: 1, stime: '10:00', time: '0:01', command: 'node /app/plain.js' },
					{ pid: 2002, ppid: 1, stime: '10:02', time: '0:05', command: 'node /app/sdk-api.js' },
				],
			}
		)
		expect(result.success).toBe(true)
		expect(result.data.agentAvailable).toBe(true)
		expect(result.data.processes).toHaveLength(2)
		expect(result.data.processes[0]).toMatchObject({
			pid: 2002,
			sdkRegistered: true,
			cpuPercent: 18.4,
			rss: 64_000_000,
			timerCount: 8,
		})
		expect(result.data.processes[1]).toMatchObject({ pid: 1001, sdkRegistered: false })

		// --sdk-only 仅保留已注册 SDK 的进程
		const sdkOnly = await psPlugin.execute(
			{
				pid: 0,
				port: 9229,
				json: true,
				output: () => {},
				agentClient: {
					listProcesses: vi.fn(async () => [
						{
							pid: 2002,
							registered_subjects: ['CPU'],
							intervals: {},
							updated_at: {},
							latest_heartbeat_time: 1,
							latest: { error_count: 0, timer_count: 0 },
						},
					]),
				} as any,
			},
			{
				sdkOnly: true,
				_discover: () => [
					{ pid: 1001, ppid: 1, stime: '10:00', time: '0:01', command: 'node /app/plain.js' },
					{ pid: 2002, ppid: 1, stime: '10:02', time: '0:05', command: 'node /app/sdk-api.js' },
				],
			}
		)
		expect(sdkOnly.data.processes).toHaveLength(1)
		expect(sdkOnly.data.processes[0].pid).toBe(2002)
	})
})
