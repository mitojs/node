import { calculateCpuPercent } from '@mitojs/node-shared/recipes'
import { FUNCTION_WRAPPER, wait } from '../helper.js'
import { InspectorSession } from './inspector-session.js'

export interface PassiveInspectorSnapshot {
	cpuPercent: number
	cpuUserPercent: number
	rss: number
	heapUsed: number
	heapTotal: number
	heapSpaces?: Array<{ space_name: string; space_size: number; space_used_size: number; space_available_size?: number }>
	sampledAt: number
}

interface RawSnapshot {
	cpuUsage: { user: number; system: number }
	hrtime: string
	memory: { rss: number; heapUsed: number; heapTotal: number }
	heapSpaces?: Array<{ space_name: string; space_size: number; space_used_size: number; space_available_size?: number }>
}

const COMBINED_SNAPSHOT_EXPRESSION = FUNCTION_WRAPPER(`
	const v8 = process.getBuiltinModule
		? process.getBuiltinModule('node:v8')
		: (typeof require === 'function' ? require('node:v8') : await import('node:v8'));
	return {
		cpuUsage: process.cpuUsage(),
		hrtime: String(process.hrtime.bigint()),
		memory: process.memoryUsage(),
		heapSpaces: v8.getHeapSpaceStatistics(),
	};
`)

export interface PassiveSamplerOptions {
	createSession?: (options: { timeout?: number; signal?: AbortSignal }) => InspectorSession
	warmupDelayMs?: number
}

/**
 * 在 TUI / watch 被动监控无 SDK 进程时复用单一 Inspector 连接，
 * 通过与上一帧本地差分求 CPU，避免每秒反复发送 SIGUSR1 开关目标调试器。
 */
export class PassiveInspectorSampler {
	private session?: InspectorSession
	private sessionAbort?: AbortController
	private targetPid?: number
	private targetPort?: number
	private previousCpu?: { user: number; system: number; hrtime: bigint }
	private readonly createSession: (options: { timeout?: number; signal?: AbortSignal }) => InspectorSession
	private readonly warmupDelayMs: number

	constructor(options: PassiveSamplerOptions = {}) {
		this.createSession = options.createSession ?? ((opts) => new InspectorSession(opts))
		this.warmupDelayMs = options.warmupDelayMs ?? 250
	}

	async sample(
		pid: number,
		port: number,
		options: { timeout?: number; signal?: AbortSignal } = {}
	): Promise<PassiveInspectorSnapshot> {
		if (options.signal?.aborted) {
			throw options.signal.reason ?? new DOMException('Operation cancelled', 'AbortError')
		}
		if (this.session && (this.targetPid !== pid || this.targetPort !== port)) {
			await this.dispose()
		}
		try {
			if (!this.session) {
				this.sessionAbort = new AbortController()
				const session = this.createSession({ timeout: options.timeout ?? 10000, signal: this.sessionAbort.signal })
				this.session = session
				this.targetPid = pid
				this.targetPort = port
				this.previousCpu = undefined
				await this.withAbort(
					async () => {
						await session.open(pid, port)
						await session.connect(port)
					},
					options.signal,
					() => this.sessionAbort?.abort()
				)
			}
			const session = this.session
			const readRaw = () => this.withAbort(() => session.evaluate(COMBINED_SNAPSHOT_EXPRESSION), options.signal)
			let first = this.previousCpu
			let current: RawSnapshot
			if (!first) {
				const initial = (await readRaw()) as RawSnapshot
				first = {
					user: initial.cpuUsage.user,
					system: initial.cpuUsage.system,
					hrtime: BigInt(initial.hrtime),
				}
				await wait(this.warmupDelayMs, options.signal)
				current = (await readRaw()) as RawSnapshot
			} else {
				current = (await readRaw()) as RawSnapshot
			}
			const currentHrtime = BigInt(current.hrtime)
			const elapsedMicros = Math.max(1, Number(currentHrtime - first.hrtime) / 1000)
			const userDiff = Math.max(0, current.cpuUsage.user - first.user)
			const systemDiff = Math.max(0, current.cpuUsage.system - first.system)
			const cpu = calculateCpuPercent(userDiff, systemDiff, elapsedMicros)
			this.previousCpu = {
				user: current.cpuUsage.user,
				system: current.cpuUsage.system,
				hrtime: currentHrtime,
			}
			return {
				cpuPercent: cpu.load,
				cpuUserPercent: cpu.useLoad,
				rss: current.memory.rss,
				heapUsed: current.memory.heapUsed,
				heapTotal: current.memory.heapTotal,
				heapSpaces: Array.isArray(current.heapSpaces) ? current.heapSpaces : undefined,
				sampledAt: Date.now(),
			}
		} catch (error) {
			// 连接异常或首次建连被取消时必须彻底回收 owned Inspector，防止端口悬挂。
			await this.dispose().catch(() => {})
			throw error
		}
	}

	async dispose(): Promise<void> {
		const session = this.session
		const abort = this.sessionAbort
		this.session = undefined
		this.sessionAbort = undefined
		this.targetPid = undefined
		this.targetPort = undefined
		this.previousCpu = undefined
		abort?.abort()
		if (session) {
			await session.dispose(false)
		}
	}

	private async withAbort<T>(fn: () => Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> {
		if (!signal) return fn()
		if (signal.aborted) {
			onAbort?.()
			throw signal.reason ?? new DOMException('Operation cancelled', 'AbortError')
		}
		let handleAbort: (() => void) | undefined
		const aborted = new Promise<never>((_resolve, reject) => {
			handleAbort = () => {
				onAbort?.()
				reject(signal.reason ?? new DOMException('Operation cancelled', 'AbortError'))
			}
			signal.addEventListener('abort', handleAbort, { once: true })
		})
		try {
			return await Promise.race([fn(), aborted])
		} finally {
			if (handleAbort) signal.removeEventListener('abort', handleAbort)
		}
	}
}
