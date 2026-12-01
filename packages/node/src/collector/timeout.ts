import { unwrap, wrap } from '../shared/shimmer'
import { captureRawStackTarget, formatRawStackTarget, type TargetObject } from '../shared/stack'
import { BaseCollector } from './base'

const TIMER_DESTROYED_KEY = '_destroyed'
const TIMEOUTS = ['setTimeout', 'setInterval'] as const

type TimeoutTypes = 'setTimeout' | 'setInterval'
type Timer = NodeJS.Timer & {
	[TIMER_DESTROYED_KEY]: boolean
}

export interface TimeoutCollectorOptions {
	maxTracked?: number
	captureStack?: boolean
	pruneEvery?: number
}

class TimeoutEntry {
	private _formatted?: string
	constructor(
		readonly timer: Timer,
		readonly name: TimeoutTypes,
		private readonly _rawStack: TargetObject | null
	) {}

	get stack(): string {
		if (this._formatted !== undefined) return this._formatted
		this._formatted = this._rawStack ? formatRawStackTarget(this._rawStack) : ''
		return this._formatted
	}
}

export type TimeoutInfo = {
	name: TimeoutTypes
	stack: string
	timer: Timer
}
export type TimeoutData = Map<number, TimeoutInfo>

export class TimeoutCollector extends BaseCollector<TimeoutData> {
	private _timeoutMap: Map<number, TimeoutInfo> = new Map()
	private _dropped = 0
	private _active = true
	private _maxTracked = 1000
	private _captureStack = true
	private _pruneEvery = 128
	private _sinceLastPrune = 0

	constructor(options?: TimeoutCollectorOptions) {
		super()
		if (options?.maxTracked && Number.isFinite(options.maxTracked) && options.maxTracked > 0) {
			this._maxTracked = Math.floor(options.maxTracked)
		}
		if (options?.captureStack !== undefined) {
			this._captureStack = options.captureStack
		}
		if (options?.pruneEvery && Number.isFinite(options.pruneEvery) && options.pruneEvery > 0) {
			this._pruneEvery = Math.floor(options.pruneEvery)
		}
	}

	getDroppedCount() {
		return this._dropped
	}

	private pruneDestroyed(): void {
		this._sinceLastPrune = 0
		for (const [id, info] of this._timeoutMap) {
			if (info.timer._destroyed) this._timeoutMap.delete(id)
		}
	}

	// 劫持 setTimeout 和 setInterval
	listen() {
		let id = 0
		const that = this
		const ownedWrappers: Partial<Record<TimeoutTypes, typeof setTimeout | typeof setInterval>> = {}
		const wrapFn = (originalSetTimeout: typeof setTimeout | typeof setInterval, name: TimeoutTypes) => {
			const wrapper = function (this: any, ...args: any) {
				const timer = originalSetTimeout.apply(this, args)
				if (!that._active) return timer
				// 性能关键路径：仅在达到容量上限或固定步长时惰性清理已销毁句柄，将热路径从 O(N) 降至均摊 O(1)。
				if (that._timeoutMap.size >= that._maxTracked || ++that._sinceLastPrune >= that._pruneEvery) {
					that.pruneDestroyed()
					if (that._timeoutMap.size >= that._maxTracked) {
						that._dropped++
						return timer
					}
				}
				const rawStack = that._captureStack ? captureRawStackTarget(name, 2, wrapper) : null
				that._timeoutMap.set(++id, new TimeoutEntry(timer as any as Timer, name, rawStack))
				return timer
			} as typeof setTimeout
			return wrapper
		}

		TIMEOUTS.forEach((name) => {
			// we have to restore the name of current function we wrapped, because prepareStackTrace will retrieve it on stacks
			ownedWrappers[name] = wrap(global, name, wrapFn)
		})
		return () => {
			this._active = false
			// 后安装的第三方可能仍引用 SDK 中间层；保留其包装，旧 SDK 层只透明转发。
			TIMEOUTS.forEach((name) => {
				if (global[name] === ownedWrappers[name]) unwrap(global, name)
			})
		}
	}

	public get(): TimeoutData {
		this.pruneDestroyed()
		return this._timeoutMap
	}

	destroy(): void {
		// unwrap setTimeout and setInterval
		super.destroy()
		this._timeoutMap.clear()
	}
}
