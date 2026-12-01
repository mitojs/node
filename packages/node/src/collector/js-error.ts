import { BaseCollector } from './base'

export class JsErrorCollector extends BaseCollector<Error> {
	// 使用 Set 防止同一回调被重复注册导致重复通知，并支持精确取消订阅。
	private _subscribers: Set<(err: Error) => void> = new Set()

	private handleError(err: Error) {
		for (const cb of this._subscribers) cb(err)
	}

	public get() {
		return undefined
	}

	subscribe(cb: ((err: Error) => void) | Array<(err: Error) => void>): () => void {
		const callbacks = Array.isArray(cb) ? cb : [cb]
		for (const fn of callbacks) this._subscribers.add(fn)
		return () => {
			for (const fn of callbacks) this._subscribers.delete(fn)
		}
	}

	protected listen() {
		const boundHandleError = this.handleError.bind(this)
		// Monitor 不改变 Node 对致命异常和未处理拒绝的默认退出语义。
		process.on('uncaughtExceptionMonitor', boundHandleError)
		return () => {
			process.off('uncaughtExceptionMonitor', boundHandleError)
		}
	}

	destroy(): void {
		super.destroy()
		this._subscribers.clear()
	}
}
