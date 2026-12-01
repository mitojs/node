import type { BaseCollector } from '../collector/base'
import { TimeoutCollector, type TimeoutCollectorOptions } from '../collector/timeout'
import { SubjectNames } from '../shared'
import { BaseMonitoringSubject } from './base'

export type SerializedTimeoutData = Array<{
	id: number
	name: string
	stack: string
	destroyed: boolean
}>

export class TimeoutSubject extends BaseMonitoringSubject<SerializedTimeoutData> {
	private readonly _collectorOptions?: TimeoutCollectorOptions

	constructor(options?: { interval?: number } & TimeoutCollectorOptions) {
		super({ interval: options?.interval || 5000 })
		this._collectorOptions = options
		// BaseMonitoringSubject 构造函数先于子类字段赋值调用 createCollector，因此此处应用自定义配置。
		if (options && this.collector instanceof TimeoutCollector) {
			this.collector.destroy()
			this.collector = new TimeoutCollector(options) as unknown as BaseCollector<SerializedTimeoutData>
		}
	}

	protected createCollector(): BaseCollector<SerializedTimeoutData> {
		// TimeoutCollector 的 listen() 会在 BaseCollector 构造函数中自动调用，劫持 setTimeout/setInterval
		return new TimeoutCollector(this._collectorOptions) as unknown as BaseCollector<SerializedTimeoutData>
	}

	getSubjectName() {
		return SubjectNames.Timeout
	}

	// Map 无法直接 JSON.stringify，需转为数组
	start(options?: { interval: number }) {
		if (options?.interval) {
			this._interval = options.interval
		}
		this.clearTimer()
		if (this.closed) {
			return
		}
		this._timer = this.scheduleInterval(() => {
			const rawData = (this.collector as unknown as TimeoutCollector)?.get()
			if (rawData) {
				const serialized: SerializedTimeoutData = []
				for (const [id, info] of rawData.entries()) {
					serialized.push({
						id,
						name: info.name,
						stack: info.stack,
						destroyed: info.timer._destroyed ?? false,
					})
				}
				this.next(serialized)
			}
		}, this._interval)
		this._timer.unref?.()
	}
}
