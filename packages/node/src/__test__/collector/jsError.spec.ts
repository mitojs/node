import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JsErrorCollector } from '../../collector/js-error'

describe('JSErrorCollector', () => {
	let collector: JsErrorCollector

	beforeEach(() => {
		collector = new JsErrorCollector()
	})

	afterEach(() => {
		collector.destroy()
	})

	describe('subscribe', () => {
		// 验证 subscribe() 支持单个回调、回调数组、自动去重与取消订阅
		it('should deduplicate repeated subscribers and return an unsubscribe callback', () => {
			const subscriber1 = vi.fn()
			const unsub1 = collector.subscribe(subscriber1)
			expect(collector['_subscribers'].has(subscriber1)).toBe(true)
			expect(collector['_subscribers'].size).toBe(1)

			const subscriber2 = vi.fn()
			collector.subscribe([subscriber1, subscriber2])
			expect(collector['_subscribers'].has(subscriber1)).toBe(true)
			expect(collector['_subscribers'].has(subscriber2)).toBe(true)
			// 重复订阅同一回调不应重复触发
			expect(collector['_subscribers'].size).toBe(2)

			unsub1()
			expect(collector['_subscribers'].has(subscriber1)).toBe(false)
			expect(collector['_subscribers'].size).toBe(1)
		})
	})

	describe('event listening', () => {
		// 验证初始化时已注册事件监听器
		it('should register event listeners on initialization', () => {
			expect(collector['_teardown']).toHaveLength(1)
		})

		// 验证 uncaughtException 触发时，订阅者会收到对应错误
		it('should call subscribers when uncaughtException occurs', () => {
			const subscriber = vi.fn()
			collector.subscribe(subscriber)
			const error = new Error('Test error')

			process.emit('uncaughtExceptionMonitor', error)

			expect(subscriber).toHaveBeenCalledWith(error)
			expect(subscriber).toHaveBeenCalledTimes(1)
		})

		// 验证存在多个订阅者时，所有订阅者都会收到错误通知
		it('should call all subscribers when error occurs', () => {
			const subscriber1 = vi.fn()
			const subscriber2 = vi.fn()
			collector.subscribe([subscriber1, subscriber2])
			const error = new Error('Test error')

			process.emit('uncaughtExceptionMonitor', error)

			expect(subscriber1).toHaveBeenCalledWith(error)
			expect(subscriber2).toHaveBeenCalledWith(error)
		})
	})

	describe('destroy', () => {
		// 验证 destroy() 会清空订阅者与 teardown(清理函数)，并移除事件监听器
		it('should clear subscribers and teardown functions(remove event listeners)', () => {
			const subscriber = vi.fn()
			collector.subscribe(subscriber)
			const error = new Error('Test error')
			process.emit('uncaughtExceptionMonitor', error)
			expect(subscriber).toHaveBeenCalledWith(error)
			expect(collector['_subscribers'].size).toBe(1)
			expect(collector['_teardown']).toHaveLength(1)

			// 重置计数
			subscriber.mockClear()
			// destroy 后，监听器应该被移除
			collector.destroy()

			// 添加临时监听器防止 Vitest 捕获 uncaughtException
			const noop = () => {}
			process.on('uncaughtException', noop)
			process.emit('uncaughtExceptionMonitor', error)
			process.off('uncaughtException', noop)

			expect(collector['_subscribers'].size).toBe(0)
			expect(collector['_teardown']).toHaveLength(0)
			expect(subscriber).not.toHaveBeenCalled()
		})
	})
})
