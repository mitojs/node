import { getHeapSnapshotInjectable } from '@mitojs/node-shared/recipes'
import type { DiagnosticPlugin } from '../core/plugin.js'
import { ensureSession, FUNCTION_WRAPPER, genFilename, ok } from '../helper.js'

export const heapSnapshotPlugin: DiagnosticPlugin = {
	name: 'heapsnapshot',
	label: '保存堆快照',
	description: 'get heapsnapshot of the target process',
	// 仅保留 --dir，去掉 -d 以避免与 cpuprofile/diagnose 的 -d (--duration) 短参冲突。
	options: [{ flags: '--dir <dir>', description: 'directory to save the snapshot' }],
	async execute(ctx, options) {
		const session = await ensureSession(ctx)
		const filename = genFilename('heapsnapshot', options.dir)
		await session.evaluate(FUNCTION_WRAPPER(getHeapSnapshotInjectable(filename)))
		return ok({ filename }, 'inspector')
	},
}
