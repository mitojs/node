import { describe, expect, it } from 'vitest'
import {
	backspace,
	clearInput,
	createInputState,
	deleteForward,
	deleteWordBackward,
	insertText,
	moveCursor,
	moveEnd,
	moveHome,
	renderInputCursor,
} from '../../tui/input.js'

describe('terminal cursor input editor', () => {
	it('inserts ASCII, CJK and multi-char paste at cursor position without losing characters', () => {
		let state = createInputState('10000')
		expect(state.cursor).toBe(5)
		expect(renderInputCursor(state.value, state.cursor)).toBe('10000▏')

		state = moveCursor(state, -2)
		expect(state.cursor).toBe(3)
		expect(renderInputCursor(state.value, state.cursor)).toBe('100▏00')

		state = insertText(state, '5')
		expect(state).toEqual({ value: '100500', cursor: 4 })

		state = moveHome(state)
		state = insertText(state, '路径/\r\n')
		expect(state).toEqual({ value: '路径/100500', cursor: 3 })
	})

	it('supports backspace, forward delete, Ctrl+W word delete, Home/End and Ctrl+U clear', () => {
		let state = createInputState('/tmp/my-dir/out')
		state = backspace(state)
		expect(state.value).toBe('/tmp/my-dir/ou')
		state = moveCursor(state, -2)
		state = deleteForward(state)
		expect(state.value).toBe('/tmp/my-dir/u')
		state = moveEnd(state)
		state = deleteWordBackward(state)
		expect(state.value).toBe('/tmp/my-dir/')
		state = clearInput()
		expect(state).toEqual({ value: '', cursor: 0 })
	})
})
