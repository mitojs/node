export interface TargetObject extends Error {
	functionName?: string
}

function prepareStackTrace(dummyObject: TargetObject, v8StackTrace: NodeJS.CallSite[]) {
	const stack: string[] = []
	for (const frame of v8StackTrace) {
		const filename = frame.getFileName() || ''
		const lineno = frame.getLineNumber() || ''
		const column = frame.getColumnNumber() || ''
		if (dummyObject.functionName && frame.getFunctionName() !== dummyObject.functionName) {
			return `${filename}:${lineno}:${column}`
		}
		stack.push(`${filename}:${lineno}:${column}`)
	}
	return stack.join('\n')
}

export function getStackFilePath(functionName?: string, callSiteFrameIndex = 6) {
	const oldLimit = Error.stackTraceLimit
	Error.stackTraceLimit = callSiteFrameIndex
	const dummyObject = {
		functionName,
	} as TargetObject

	const v8Handler = Error.prepareStackTrace

	//@ts-ignore
	Error.prepareStackTrace = prepareStackTrace
	// 运行完 captureStackTrace 会给 target 赋值 stack 属性
	Error.captureStackTrace(dummyObject, getStackFilePath)

	// 避免 v8 懒加载，在还原 prepareStackTrace 和 stackTraceLimit 前取出 stack
	const stack = dummyObject.stack as string
	Error.prepareStackTrace = v8Handler
	Error.stackTraceLimit = oldLimit
	return stack
}

/**
 * 轻量原始调用栈捕获：仅记录 raw CallSite 对象而不分配额外闭包，
 * 短命定时器（如立即 clearTimeout）完全避免字符串格式化与闭包开销。
 */
export function captureRawStackTarget(
	functionName: string | undefined,
	callSiteFrameIndex: number,
	omitFn: Function
): TargetObject {
	const dummyObject = { functionName } as TargetObject
	const oldLimit = Error.stackTraceLimit
	if (oldLimit !== callSiteFrameIndex) Error.stackTraceLimit = callSiteFrameIndex
	Error.captureStackTrace(dummyObject, omitFn)
	if (oldLimit !== callSiteFrameIndex) Error.stackTraceLimit = oldLimit
	return dummyObject
}

export function formatRawStackTarget(dummyObject: TargetObject): string {
	const handler = Error.prepareStackTrace
	Error.prepareStackTrace = prepareStackTrace
	try {
		return (dummyObject.stack as string) || ''
	} finally {
		Error.prepareStackTrace = handler
	}
}

// 捕获时保留创建调用栈，诊断真正消费活跃定时器时才格式化；短命句柄不承担字符串化成本。
export function captureStackFilePath(functionName?: string, callSiteFrameIndex = 6): () => string {
	const dummyObject = captureRawStackTarget(functionName, callSiteFrameIndex, captureStackFilePath)
	let cached: string | undefined
	return () => {
		if (cached !== undefined) return cached
		cached = formatRawStackTarget(dummyObject)
		return cached
	}
}
