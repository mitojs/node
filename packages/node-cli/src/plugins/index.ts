import { registry } from '../core/registry.js'
import { cpuProfilePlugin } from './cpu-profile.js'
import { diagnosePlugin } from './diagnose.js'
import { errorsPlugin } from './errors.js'
import { heapSnapshotPlugin } from './heap-snapshot.js'
import { historyPlugin } from './history.js'
import { memoryPlugin } from './memory.js'
import { monitorCpuPlugin } from './monitor-cpu.js'
import { monitorMemoryPlugin } from './monitor-memory.js'
import { psPlugin } from './ps.js'
import { reportPlugin } from './report.js'
import { runCodePlugin } from './run-code.js'
import { startInspectPlugin } from './start-inspect.js'
import { stopInspectPlugin } from './stop-inspect.js'
import { timersPlugin } from './timers.js'
import { watchPlugin } from './watch.js'

export function registerBuiltinPlugins() {
	registry.register(cpuProfilePlugin)
	registry.register(heapSnapshotPlugin)
	registry.register(memoryPlugin)
	registry.register(reportPlugin)
	registry.register(startInspectPlugin)
	registry.register(stopInspectPlugin)
	registry.register(runCodePlugin)
	registry.register(monitorCpuPlugin)
	registry.register(monitorMemoryPlugin)
	registry.register(timersPlugin)
	registry.register(diagnosePlugin)
	registry.register(historyPlugin)
	registry.register(errorsPlugin)
	registry.register(psPlugin)
	registry.register(watchPlugin)
}
