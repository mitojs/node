import * as http from 'node:http'

export interface MetricsData {
	cpu?: { load: number; useLoad: number } | null
	memory?: { heapInfo: any; heapSpaces: any; memory: NodeJS.MemoryUsage } | null
	errors?: any[]
	timers?: any[]
	event_loop?: { min?: number; mean?: number; p50?: number; p95?: number; p99?: number; max?: number } | null
	last_updated?: number
}

export interface ProcessInfo {
	metrics: MetricsData | null
	registeredSubjects: string[]
	updatedAt: Record<string, number>
	intervals: Record<string, number>
	truncated: { errors: number; timers: number }
	counts?: { errors: number; timers: number }
	sdkVersion?: string
	agentVersion?: string
}

export interface RegisteredProcessSummary {
	pid: number
	registered_subjects: string[]
	intervals: Record<string, number>
	updated_at: Record<string, number>
	latest_heartbeat_time: number
	sdk_version?: string
	latest: {
		cpu_load?: number
		cpu_use_load?: number
		rss?: number
		heap_used?: number
		heap_total?: number
		error_count: number
		timer_count: number
		event_loop_p99?: number
	}
}

export interface CpuSeriesPoint {
	at: number
	load: number
	use_load: number
}

export interface MemorySeriesPoint {
	at: number
	rss: number
	heap_used: number
	heap_total: number
}

export interface EventLoopSeriesPoint {
	at: number
	p50: number
	p95: number
	p99: number
	max: number
}

export interface MetricsSeriesResponse {
	success: boolean
	pid: number
	server_time_ms: number
	registered_subjects: string[]
	updated_at: Record<string, number>
	intervals: Record<string, number>
	cpu: CpuSeriesPoint[]
	memory: MemorySeriesPoint[]
	event_loop: EventLoopSeriesPoint[]
}

const IDENTITY_CACHE_TTL_MS = 15_000

export class AgentClient {
	private baseUrls: string[]
	private verifiedAt = 0
	private agentVersion?: string

	constructor(
		port = Number(process.env.MITO_AGENT_TCP_PORT) || 16666,
		private options: { timeout?: number; signal?: AbortSignal } = {}
	) {
		this.baseUrls = [`http://127.0.0.1:${port}`, `http://[::1]:${port}`]
	}

	/** 缓存已校验通过的 Agent 身份，减少高频轮询对 /info 的重复握手，失败时自动清除缓存重验。 */
	async isAvailable(signal?: AbortSignal): Promise<boolean> {
		const now = Date.now()
		if (this.verifiedAt > 0 && now - this.verifiedAt < IDENTITY_CACHE_TTL_MS) {
			return true
		}
		for (const baseUrl of this.baseUrls) {
			const res = await this.fetchFrom(baseUrl, '/info', signal)
			// A valid JSON response alone must never authorize attaching to a different local service.
			if (res?.name === 'mitojs-agent' && res.protocol_version === 1 && res.status === 'running') {
				this.baseUrls = [baseUrl]
				this.verifiedAt = Date.now()
				this.agentVersion = typeof res.version === 'string' && res.version.trim() ? res.version.trim() : undefined
				return true
			}
		}
		this.verifiedAt = 0
		this.agentVersion = undefined
		return false
	}

	getAgentVersion(): string | undefined {
		return this.agentVersion
	}

	invalidateIdentity(): void {
		this.verifiedAt = 0
		this.agentVersion = undefined
	}

	async getMetrics(pid: number, signal?: AbortSignal): Promise<MetricsData | null> {
		return (await this.getProcessInfo(pid, { signal }))?.metrics ?? null
	}

	async getProcessInfo(
		pid: number,
		requestOptions: { summary?: boolean; signal?: AbortSignal } = {}
	): Promise<ProcessInfo | null> {
		const query = requestOptions.summary ? '?summary=true' : ''
		const res = await this.fetchFrom(this.baseUrls[0], `/metrics/${pid}${query}`, requestOptions.signal)
		if (res === null) {
			this.verifiedAt = 0
			this.agentVersion = undefined
			return null
		}
		if (!res.success) return null
		const info: ProcessInfo = {
			metrics: res.data ?? null,
			registeredSubjects: res.registered_subjects ?? [],
			updatedAt: res.updated_at ?? {},
			intervals: res.intervals ?? {},
			truncated: { errors: res.truncated?.errors ?? 0, timers: res.truncated?.timers ?? 0 },
		}
		if (res.counts && typeof res.counts.errors === 'number' && typeof res.counts.timers === 'number') {
			info.counts = { errors: res.counts.errors, timers: res.counts.timers }
		}
		if (typeof res.sdk_version === 'string' && res.sdk_version.trim()) {
			info.sdkVersion = res.sdk_version.trim()
		}
		if (this.agentVersion) {
			info.agentVersion = this.agentVersion
		}
		return info
	}

	async listProcesses(signal?: AbortSignal): Promise<RegisteredProcessSummary[] | null> {
		const res = await this.fetchFrom(this.baseUrls[0], '/processes', signal)
		if (!res?.success || !Array.isArray(res.processes)) return null
		return res.processes as RegisteredProcessSummary[]
	}

	async getSeries(
		pid: number,
		requestOptions: { windowMs?: number; since?: number; signal?: AbortSignal } = {}
	): Promise<MetricsSeriesResponse | null> {
		const params = new URLSearchParams()
		if (requestOptions.windowMs !== undefined) params.set('window_ms', String(Math.floor(requestOptions.windowMs)))
		if (requestOptions.since !== undefined) params.set('since', String(Math.floor(requestOptions.since)))
		const suffix = params.size ? `?${params.toString()}` : ''
		const res = await this.fetchFrom(this.baseUrls[0], `/metrics/${pid}/series${suffix}`, requestOptions.signal)
		if (!res?.success) return null
		return {
			success: true,
			pid: res.pid ?? pid,
			server_time_ms: res.server_time_ms ?? Date.now(),
			registered_subjects: Array.isArray(res.registered_subjects) ? res.registered_subjects : [],
			updated_at: res.updated_at ?? {},
			intervals: res.intervals ?? {},
			cpu: Array.isArray(res.cpu) ? res.cpu : [],
			memory: Array.isArray(res.memory) ? res.memory : [],
			event_loop: Array.isArray(res.event_loop) ? res.event_loop : [],
		}
	}

	private fetchFrom(baseUrl: string, path: string, callSignal?: AbortSignal): Promise<any> {
		return new Promise((resolve, reject) => {
			const signal = callSignal ?? this.options.signal
			if (signal?.aborted) {
				reject(signal.reason ?? new DOMException('Operation cancelled', 'AbortError'))
				return
			}
			let finished = false
			let deadline: ReturnType<typeof setTimeout> | undefined
			const done = (data: any) => {
				if (finished) return
				finished = true
				if (deadline) clearTimeout(deadline)
				signal?.removeEventListener('abort', abort)
				resolve(data)
			}
			const abort = () => {
				if (finished) return
				finished = true
				if (deadline) clearTimeout(deadline)
				req.destroy()
				signal?.removeEventListener('abort', abort)
				reject(signal?.reason ?? new DOMException('Operation cancelled', 'AbortError'))
			}
			const req = http.get(`${baseUrl}${path}`, { timeout: Math.min(this.options.timeout ?? 2000, 2000) }, (res) => {
				let body = ''
				res.setEncoding('utf8')
				res.on('data', (chunk) => {
					body += chunk
					if (body.length > 2 * 1024 * 1024) {
						req.destroy()
						done(null)
					}
				})
				res.on('error', () => done(null))
				res.on('end', () => {
					if (res.statusCode !== 200) {
						done(null)
						return
					}
					try {
						done(JSON.parse(body))
					} catch {
						done(null)
					}
				})
			})
			// Socket inactivity alone never bounds a peer that keeps sending incomplete JSON.
			deadline = setTimeout(
				() => {
					req.destroy()
					done(null)
				},
				Math.min(this.options.timeout ?? 2000, 2000)
			)
			req.on('error', () => done(null))
			req.on('timeout', () => {
				req.destroy()
				done(null)
			})
			signal?.addEventListener('abort', abort, { once: true })
		})
	}
}
