export interface InputState {
	value: string
	cursor: number
}

function charsOf(value: string): string[] {
	return Array.from(value)
}

export function createInputState(value = ''): InputState {
	const chars = charsOf(value)
	return { value, cursor: chars.length }
}

export function clampCursor(value: string, cursor: number): number {
	const length = charsOf(value).length
	return Math.max(0, Math.min(length, cursor))
}

export function insertText(state: InputState, rawText: string): InputState {
	const cleaned = rawText.replace(/[\r\n]/g, '')
	if (!cleaned) return state
	const chars = charsOf(state.value)
	const pos = clampCursor(state.value, state.cursor)
	const inserted = charsOf(cleaned)
	const next = [...chars.slice(0, pos), ...inserted, ...chars.slice(pos)]
	return { value: next.join(''), cursor: pos + inserted.length }
}

export function backspace(state: InputState): InputState {
	const chars = charsOf(state.value)
	const pos = clampCursor(state.value, state.cursor)
	if (pos <= 0) return { value: state.value, cursor: 0 }
	const next = [...chars.slice(0, pos - 1), ...chars.slice(pos)]
	return { value: next.join(''), cursor: pos - 1 }
}

export function deleteForward(state: InputState): InputState {
	const chars = charsOf(state.value)
	const pos = clampCursor(state.value, state.cursor)
	if (pos >= chars.length) return { value: state.value, cursor: chars.length }
	const next = [...chars.slice(0, pos), ...chars.slice(pos + 1)]
	return { value: next.join(''), cursor: pos }
}

/** Ctrl+W：删除光标前最近一个路径段或词，便于快速修改目录与代码参数。 */
export function deleteWordBackward(state: InputState): InputState {
	const chars = charsOf(state.value)
	const pos = clampCursor(state.value, state.cursor)
	if (pos <= 0) return { value: state.value, cursor: 0 }
	let start = pos
	while (start > 0 && /[\s/\\,-]/.test(chars[start - 1])) start--
	while (start > 0 && !/[\s/\\,-]/.test(chars[start - 1])) start--
	const next = [...chars.slice(0, start), ...chars.slice(pos)]
	return { value: next.join(''), cursor: start }
}

export function clearInput(): InputState {
	return { value: '', cursor: 0 }
}

export function moveCursor(state: InputState, delta: number): InputState {
	return { value: state.value, cursor: clampCursor(state.value, state.cursor + delta) }
}

export function moveHome(state: InputState): InputState {
	return { value: state.value, cursor: 0 }
}

export function moveEnd(state: InputState): InputState {
	return { value: state.value, cursor: charsOf(state.value).length }
}

export function renderInputCursor(value: string, cursor: number): string {
	const chars = charsOf(value)
	const pos = clampCursor(value, cursor)
	return `${chars.slice(0, pos).join('')}▏${chars.slice(pos).join('')}`
}
