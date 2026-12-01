import { afterEach, describe, expect, it, vi } from 'vitest'
import { TimeoutCollector } from '../../collector/timeout'
import { wrap } from '../../shared/shimmer'

describe('TimeoutCollector', () => {
	afterEach(() => {
		vi.clearAllMocks()
	})
	describe('init And destroy', () => {
		// 验证创建实例对象时，是否有劫持setTimeout和setInterval
		// 验证 destroy 后，是否恢复原始的 setTimeout 和 setInterval
		it('should init collector And hijack setTimeout and setInterval', () => {
			const originalSetTimeout = global.setTimeout
			const originalSetInterval = global.setInterval

			const collector = new TimeoutCollector()
			expect(global.setTimeout).not.toBe(originalSetTimeout)
			expect(global.setInterval).not.toBe(originalSetInterval)
			expect(collector['_teardown']).toHaveLength(1)

			collector.destroy()
			// 恢复劫持前
			expect(global.setTimeout).toBe(originalSetTimeout)
			expect(global.setInterval).toBe(originalSetInterval)
		})
	})

	describe('get', () => {
		it('should return the timeout map', () => {
			// 验证 get方法可以拿到定时器的调用栈信息和name
			const collector = new TimeoutCollector()
			const timeoutMap = collector.get()
			expect(timeoutMap).toBeDefined()
			expect(timeoutMap.size).toBe(0)

			const time1 = setTimeout(() => {}, 1000)
			const time2 = setInterval(() => {}, 1000)

			expect(timeoutMap.size).toBe(2)
			expect(timeoutMap.get(1)?.name).toBe('setTimeout')
			console.log(timeoutMap.get(1)?.stack, 888)
			expect(timeoutMap.get(1)?.stack).toContain('timeout.spec.ts')
			expect(timeoutMap.get(2)?.name).toBe('setInterval')
			expect(timeoutMap.get(2)?.stack).toContain('timeout.spec.ts')

			// 清除定时器
			collector.destroy()
			expect(timeoutMap.size).toBe(0)
			clearTimeout(time1)
			clearInterval(time2)
		})

		it('prunes destroyed handles lazily without scanning on every creation and supports captureStack: false', () => {
			const collector = new TimeoutCollector({ maxTracked: 4, captureStack: false, pruneEvery: 128 })
			const getSpy = vi.spyOn(collector, 'get')
			const created: NodeJS.Timeout[] = []
			for (let i = 0; i < 6; i++) {
				const t = setTimeout(() => {}, 60000)
				clearTimeout(t)
				created.push(t)
			}
			// 热路径不再每次 setTimeout 都全表调用 get()
			expect(getSpy).not.toHaveBeenCalled()
			// 已清除的句柄会在满容惰性清理时被回收，不误记为丢弃
			expect(collector.getDroppedCount()).toBe(0)
			const active = setTimeout(() => {}, 60000)
			const snap = collector.get()
			expect(snap.size).toBe(1)
			expect([...snap.values()][0].stack).toBe('')
			clearTimeout(active)
			collector.destroy()
		})
	})
})

describe('timer wrapper ownership', () => {
	it.each(['setTimeout', 'setInterval'] as const)(
		'preserves a later third-party %s wrapper and stops SDK recording after destroy',
		(name) => {
			const originalTimeout = global.setTimeout
			const originalInterval = global.setInterval
			const collector = new TimeoutCollector()
			let calls = 0
			let timer: NodeJS.Timeout | undefined
			wrap(
				global,
				name,
				(original) =>
					function (this: unknown, ...args: Parameters<typeof setTimeout>) {
						calls++
						return original.apply(this, args)
					} as typeof setTimeout
			)
			const thirdParty = global[name]
			try {
				collector.destroy()
				expect(global[name]).toBe(thirdParty)
				timer = global[name](() => {}, 60000)
				expect(calls).toBe(1)
				expect(collector.get().size).toBe(0)
			} finally {
				if (timer) clearTimeout(timer)
				collector.destroy()
				global.setTimeout = originalTimeout
				global.setInterval = originalInterval
			}
		}
	)
})
