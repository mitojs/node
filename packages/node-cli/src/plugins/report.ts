import type { DiagnosticPlugin } from '../core/plugin.js'
import { ensureSession, FUNCTION_WRAPPER, genFilename, ok } from '../helper.js'
export const reportPlugin: DiagnosticPlugin = {
	name: 'report',
	label: '保存进程报告',
	description: 'Save a Node.js process diagnostic report',
	// 仅保留 --dir，去掉 -d 以避免与 -d (--duration) 短参冲突。
	options: [{ flags: '--dir <dir>', description: 'directory to save the report' }],
	async execute(ctx, options) {
		const session = await ensureSession(ctx)
		const filename = genFilename('json', options.dir)
		await session.evaluate(
			FUNCTION_WRAPPER(`
			if (!process.report || typeof process.report.writeReport !== 'function') throw new Error('process.report is unavailable');
			process.report.writeReport(${JSON.stringify(filename)});
		`)
		)
		return ok({ filename }, 'inspector')
	},
}
