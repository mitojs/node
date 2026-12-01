import type { EventLoopDelayData } from '@mitojs/node-shared/types'
import type { BaseCollector } from '../collector/base'
import { EventLoopDelayCollector } from '../collector/event-loop'
import { SubjectNames } from '../shared'
import { BaseMonitoringSubject } from './base'

export class EventLoopDelaySubject extends BaseMonitoringSubject<EventLoopDelayData> {
	protected createCollector(): BaseCollector<EventLoopDelayData> {
		return new EventLoopDelayCollector()
	}

	getSubjectName() {
		return SubjectNames.EventLoopDelay
	}
}
