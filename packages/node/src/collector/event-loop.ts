import { type IntervalHistogram, monitorEventLoopDelay } from 'node:perf_hooks'
import type { EventLoopDelayData } from '@mitojs/node-shared/types'
import { BaseCollector } from './base'

export type { EventLoopDelayData } from '@mitojs/node-shared/types'

const NS_TO_MS = 1e-6

function toMs(ns: number): number {
	if (!Number.isFinite(ns) || ns < 0) return 0
	return ns * NS_TO_MS
}

export interface EventLoopDelayOptions {
	resolution?: number
}

/**
 * 基于 Node.js 原生 perf_hooks.monitorEventLoopDelay 采集事件循环延迟分位数（ms），
 * 每次采样后 reset 直方图以反映当前窗口的真实卡顿情况。
 */
export class EventLoopDelayCollector extends BaseCollector<EventLoopDelayData> {
	private _histogram: IntervalHistogram

	constructor(options?: EventLoopDelayOptions) {
		super()
		const resolution =
			typeof options?.resolution === 'number' && Number.isFinite(options.resolution) && options.resolution >= 1
				? Math.floor(options.resolution)
				: 20
		this._histogram = monitorEventLoopDelay({ resolution })
		this._histogram.enable()
	}

	public get(): EventLoopDelayData {
		const data: EventLoopDelayData = {
			min: toMs(this._histogram.min),
			mean: toMs(this._histogram.mean),
			p50: toMs(this._histogram.percentile(50)),
			p95: toMs(this._histogram.percentile(95)),
			p99: toMs(this._histogram.percentile(99)),
			max: toMs(this._histogram.max),
		}
		this._histogram.reset()
		return data
	}

	destroy(): void {
		super.destroy()
		this._histogram.disable()
	}
}
