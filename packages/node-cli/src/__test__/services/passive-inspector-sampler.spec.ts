import { describe, expect, it, vi } from 'vitest'
import { PassiveInspectorSampler } from '../../services/passive-inspector-sampler.js'

describe('PassiveInspectorSampler', () => {
	it('reuses one Inspector session across polls and calculates CPU delta without waiting on subsequent ticks', async () => {
		const calls: Array<{ method: string; args?: unknown[] }> = []
		let tick = 0
		const fakeSession = {
			open: vi.fn(async (pid: number, port: number) => {
				calls.push({ method: 'open', args: [pid, port] })
			}),
			connect: vi.fn(async (port: number) => {
				calls.push({ method: 'connect', args: [port] })
			}),
			evaluate: vi.fn(async () => {
				tick++
				// 每次评估模拟前进 1 秒 wall time，消耗 250ms user + 50ms system = 30% CPU
				return {
					cpuUsage: { user: tick * 250_000, system: tick * 50_000 },
					hrtime: String(BigInt(tick) * 1_000_000_000n),
					memory: { rss: 80_000_000, heapUsed: 20_000_000, heapTotal: 40_000_000 },
					heapSpaces: [{ space_name: 'old_space', space_size: 40_000_000, space_used_size: 20_000_000 }],
				}
			}),
			dispose: vi.fn(async () => {
				calls.push({ method: 'dispose' })
			}),
		}

		const sampler = new PassiveInspectorSampler({
			createSession: () => fakeSession as any,
			warmupDelayMs: 5,
		})

		const first = await sampler.sample(1234, 9229)
		expect(first.cpuPercent).toBeCloseTo(30, 1)
		expect(first.cpuUserPercent).toBeCloseTo(25, 1)
		expect(first.rss).toBe(80_000_000)
		expect(first.heapSpaces).toHaveLength(1)
		expect(fakeSession.open).toHaveBeenCalledTimes(1)
		expect(fakeSession.connect).toHaveBeenCalledTimes(1)
		// 首次采样需要 2 次 evaluate 计算初始差值
		expect(fakeSession.evaluate).toHaveBeenCalledTimes(2)

		// 第二次采样直接复用已有连接和上一次基准，只需 1 次 evaluate
		const second = await sampler.sample(1234, 9229)
		expect(second.cpuPercent).toBeCloseTo(30, 1)
		expect(fakeSession.open).toHaveBeenCalledTimes(1)
		expect(fakeSession.evaluate).toHaveBeenCalledTimes(3)

		// 切换目标 PID 时自动释放旧会话并重新打开
		await sampler.sample(5678, 9229)
		expect(fakeSession.dispose).toHaveBeenCalledTimes(1)
		expect(fakeSession.open).toHaveBeenCalledTimes(2)

		await sampler.dispose()
		expect(fakeSession.dispose).toHaveBeenCalledTimes(2)
	})
})
