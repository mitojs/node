import type { DiagnosticPlugin } from '../core/plugin.js'
import { fail, ok } from '../helper.js'
import { getNodeProcesses, type NodeProcess } from '../shared/command.js'

export interface ListedNodeProcess extends NodeProcess {
	sdkRegistered: boolean
	subjects: string[]
	cpuPercent?: number
	rss?: number
	heapUsed?: number
	errorCount?: number
	timerCount?: number
	eventLoopP99?: number
}

export const psPlugin: DiagnosticPlugin = {
	name: 'ps',
	aliases: ['list'],
	label: '列出 Node.js 进程',
	description: 'List local Node.js processes and highlight those registered with @mitojs/node SDK',
	requiresTarget: false,
	options: [{ flags: '--sdk-only', description: 'Only list processes currently registered with the local Agent' }],
	async execute(ctx, options) {
		try {
			const discover: () => NodeProcess[] =
				typeof options._discover === 'function' ? options._discover : getNodeProcesses
			const osProcesses = discover().filter((proc) => proc.pid !== process.pid)
			const agentList = ctx.agentClient ? await ctx.agentClient.listProcesses(ctx.signal) : null
			const agentAvailable = agentList !== null
			const byPid = new Map((agentList ?? []).map((item) => [item.pid, item]))

			let processes: ListedNodeProcess[] = osProcesses.map((proc) => {
				const reg = byPid.get(proc.pid)
				if (!reg) {
					return { ...proc, sdkRegistered: false, subjects: [] }
				}
				return {
					...proc,
					sdkRegistered: true,
					subjects: reg.registered_subjects,
					cpuPercent: reg.latest.cpu_load,
					rss: reg.latest.rss,
					heapUsed: reg.latest.heap_used,
					errorCount: reg.latest.error_count,
					timerCount: reg.latest.timer_count,
					eventLoopP99: reg.latest.event_loop_p99,
				}
			})

			if (options.sdkOnly) {
				processes = processes.filter((proc) => proc.sdkRegistered)
			}
			// SDK 进程默认排在最前，同组内按 PID 升序，方便人眼与脚本定位目标。
			processes.sort((a, b) => Number(b.sdkRegistered) - Number(a.sdkRegistered) || a.pid - b.pid)
			return ok({ agentAvailable, processes })
		} catch (error) {
			return fail(error instanceof Error ? error.message : String(error), 'PROCESS_DISCOVERY_FAILED')
		}
	},
}
