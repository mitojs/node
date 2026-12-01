import type { DiagnosticPlugin } from '../core/plugin.js'
import { fail, ok, wait } from '../helper.js'
import { PassiveInspectorSampler } from '../services/passive-inspector-sampler.js'

export interface WatchSample {
	timestamp: string
	pid: number
	source: string
	cpuPercent: number | null
	cpuUserPercent?: number | null
	rss: number | null
	heapUsed: number | null
	heapTotal: number | null
	errors: number | null
	timers: number | null
	eventLoopP99?: number | null
}

function formatMib(bytes: number | null): string {
	return bytes === null ? '—' : `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

function formatHumanWatchLine(sample: WatchSample, cpuHistory: number[]): string {
	const time = sample.timestamp.slice(11, 19)
	const cpu = sample.cpuPercent === null ? '—' : `${sample.cpuPercent.toFixed(1)}%`
	const bars = '▁▂▃▄▅▆▇█'
	const maxCpu = Math.max(100, ...cpuHistory)
	const spark = cpuHistory
		.slice(-16)
		.map((v) => bars[Math.min(7, Math.max(0, Math.floor((v / maxCpu) * 7)))])
		.join('')
	const el = sample.eventLoopP99 != null ? `  EL99 ${sample.eventLoopP99.toFixed(1)}ms` : ''
	return `${time}  PID ${sample.pid} [${sample.source}]  CPU ${cpu.padStart(6)} ${spark.padEnd(16)}  RSS ${formatMib(sample.rss).padStart(9)}  Heap ${formatMib(sample.heapUsed)}/${formatMib(sample.heapTotal)}  Err ${sample.errors ?? '—'}  Timer ${sample.timers ?? '—'}${el}\n`
}

export const watchPlugin: DiagnosticPlugin = {
	name: 'watch',
	label: '流式监控指标',
	description: 'Stream continuous CPU, memory, error and timer snapshots (NDJSON with --json)',
	options: [
		{ flags: '--interval <ms>', description: 'Sampling interval in milliseconds (200-60000)', defaultValue: '1000' },
		{ flags: '--count <n>', description: 'Stop after N samples (default: run until Ctrl+C)' },
	],
	async execute(ctx, options) {
		const interval = Number(options.interval ?? 1000)
		if (!Number.isSafeInteger(interval) || interval < 200 || interval > 60000) {
			return fail('--interval must be an integer between 200 and 60000 ms', 'INVALID_ARGUMENT')
		}
		const count = options.count !== undefined ? Number(options.count) : undefined
		if (count !== undefined && (!Number.isSafeInteger(count) || count <= 0)) {
			return fail('--count must be a positive integer', 'INVALID_ARGUMENT')
		}

		const write: (chunk: string) => void =
			typeof options._write === 'function' ? options._write : (chunk) => process.stdout.write(chunk)
		const sampler = new PassiveInspectorSampler()
		const samples: WatchSample[] = []
		const cpuHistory: number[] = []
		try {
			for (let iteration = 0; count === undefined || iteration < count; iteration++) {
				if (ctx.signal?.aborted) break
				const tickStart = Date.now()
				const info = ctx.agentClient
					? await ctx.agentClient.getProcessInfo(ctx.pid, { summary: true, signal: ctx.signal })
					: null
				const now = Date.now()
				const isFresh = (subject: 'CPU' | 'Memory') => {
					if (!info?.registeredSubjects.includes(subject)) return false
					const sampledAt = info.updatedAt?.[subject]
					const iv = info.intervals?.[subject] || 5000
					return typeof sampledAt === 'number' && Number.isFinite(sampledAt) && now - sampledAt <= iv * 3
				}

				let cpuPercent: number | null =
					isFresh('CPU') && typeof info?.metrics?.cpu?.load === 'number' ? info.metrics.cpu.load : null
				let cpuUserPercent: number | null =
					isFresh('CPU') && typeof info?.metrics?.cpu?.useLoad === 'number' ? info.metrics.cpu.useLoad : null
				let rss: number | null =
					isFresh('Memory') && typeof info?.metrics?.memory?.memory?.rss === 'number'
						? info.metrics.memory.memory.rss
						: null
				let heapUsed: number | null =
					isFresh('Memory') && typeof info?.metrics?.memory?.memory?.heapUsed === 'number'
						? info.metrics.memory.memory.heapUsed
						: null
				let heapTotal: number | null =
					isFresh('Memory') && typeof info?.metrics?.memory?.memory?.heapTotal === 'number'
						? info.metrics.memory.memory.heapTotal
						: null
				let source = cpuPercent !== null || rss !== null ? 'agent' : 'inspector'

				if (cpuPercent === null || rss === null) {
					const snap = await sampler.sample(ctx.pid, ctx.port, { timeout: ctx.timeout, signal: ctx.signal })
					if (cpuPercent === null) {
						cpuPercent = snap.cpuPercent
						cpuUserPercent = snap.cpuUserPercent
					}
					if (rss === null) {
						rss = snap.rss
						heapUsed = snap.heapUsed
						heapTotal = snap.heapTotal
					}
					source = info?.registeredSubjects.length ? 'agent+inspector' : 'inspector'
				}

				const sample: WatchSample = {
					timestamp: new Date(now).toISOString(),
					pid: ctx.pid,
					source,
					cpuPercent,
					cpuUserPercent,
					rss,
					heapUsed,
					heapTotal,
					errors:
						typeof info?.counts?.errors === 'number'
							? info.counts.errors
							: Array.isArray(info?.metrics?.errors)
								? info.metrics.errors.length
								: null,
					timers:
						typeof info?.counts?.timers === 'number'
							? info.counts.timers
							: Array.isArray(info?.metrics?.timers)
								? info.metrics.timers.length
								: null,
					eventLoopP99: typeof info?.metrics?.event_loop?.p99 === 'number' ? info.metrics.event_loop.p99 : null,
				}
				samples.push(sample)
				if (sample.cpuPercent !== null) cpuHistory.push(sample.cpuPercent)

				if (ctx.json) {
					write(`${JSON.stringify(sample)}\n`)
				} else {
					write(formatHumanWatchLine(sample, cpuHistory))
				}

				if (count !== undefined && iteration + 1 >= count) break
				const remaining = Math.max(10, interval - (Date.now() - tickStart))
				try {
					await wait(remaining, ctx.signal)
				} catch (error) {
					// 用户按 Ctrl+C 结束持续监控视为正常终止流。
					if (ctx.signal?.aborted) break
					throw error
				}
			}
			return ok({ streamed: true, count: samples.length, samples })
		} finally {
			await sampler.dispose().catch(() => {})
		}
	},
}
