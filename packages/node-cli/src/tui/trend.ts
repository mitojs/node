import type { DashboardSample } from './model.js'

export type Metric = 'cpu' | 'cpuUser' | 'rss' | 'heapUsed' | 'heapTotal' | 'eventLoopP99'
export type ChartStyle = 'braille' | 'box' | 'ascii'
export type TimeWindowMs = 60_000 | 300_000 | 900_000
export type ScaleMode = 'baseline' | 'zoom'
export type TrendTone =
	| 'accent'
	| 'accentFill'
	| 'secondary'
	| 'memory'
	| 'memoryFill'
	| 'warning'
	| 'danger'
	| 'muted'
	| 'good'

export interface TrendSpan {
	text: string
	tone?: TrendTone
}

export interface TrendTick {
	row: number
	value: number
	label: string
}

export interface TrendOptions {
	style?: ChartStyle
	windowMs?: TimeWindowMs
	scaleMode?: ScaleMode
	secondaryMetric?: Metric
	unitScale?: number
	showReferenceLines?: boolean
	/** 在 Braille 曲线下方绘制稀疏柔和点阵阴影，仅彩色终端开启，缺失区间绝不伪造填充。 */
	areaFill?: boolean
}

interface Point {
	at: number
	value: number
	source: string
	interval: number
	expiresAt: number
	segment: number
}

export interface TrendChart {
	rows: string[]
	styledRows: TrendSpan[][]
	ticks: TrendTick[]
	axisWidth: number
	min: number
	max: number
	current: number | null
	average: number | null
	p95: number | null
	peak: number | null
	trendDirection: 'up' | 'down' | 'flat' | null
	sampleCount: number
	style: ChartStyle
	windowMs: TimeWindowMs
}

const DEFAULT_WINDOW_MS: TimeWindowMs = 60_000
const NORTH = 1
const EAST = 2
const SOUTH = 4
const WEST = 8
const BOX_GLYPHS = ['─', '│', '─', '╰', '│', '│', '╭', '├', '─', '╯', '─', '┴', '╮', '┤', '┬', '┼']
const ASCII_GLYPHS = ['-', '|', '-', '\\', '|', '|', '/', '+', '-', '/', '-', '+', '\\', '+', '+', '+']

// Unicode Braille 2×4 子像素位掩码（基准码点 U+2800）：左列 dx=0，右列 dx=1，行 dy=0..3。
const BRAILLE_BITS = [
	[0x01, 0x02, 0x04, 0x40],
	[0x08, 0x10, 0x20, 0x80],
] as const

function positive(value: number | undefined, fallback: number) {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

function niceStep(rough: number): number {
	if (!Number.isFinite(rough) || rough <= 0) return 1
	const magnitude = 10 ** Math.floor(Math.log10(rough))
	const normalized = rough / magnitude
	const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate >= normalized - Number.EPSILON) ?? 10
	return step * magnitude
}

function niceMaximum(value: number): number {
	if (value <= 0) return 1
	return niceStep(value)
}

function metricValue(sample: DashboardSample, metric: Metric): number | null {
	const raw = sample[metric]
	return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 ? raw : null
}

function metricTimestamp(sample: DashboardSample, metric: Metric): number {
	if (metric === 'cpu' || metric === 'cpuUser') return sample.cpuAt ?? sample.at
	if (metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal') return sample.memoryAt ?? sample.at
	return sample.at
}

function metricSource(sample: DashboardSample, metric: Metric): string {
	if (metric === 'cpu' || metric === 'cpuUser') return sample.cpuSource ?? sample.source
	if (metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal') return sample.memorySource ?? sample.source
	return sample.source
}

function metricInterval(sample: DashboardSample, metric: Metric, source: string): number {
	const fallback = source === 'agent' ? 5000 : 1000
	if (metric === 'cpu' || metric === 'cpuUser') return positive(sample.cpuIntervalMs, fallback)
	if (metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal')
		return positive(sample.memoryIntervalMs, fallback)
	return fallback
}

function metricStale(sample: DashboardSample, metric: Metric): boolean {
	if (metric === 'cpu' || metric === 'cpuUser') return sample.cpuStale ?? sample.stale
	if (metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal') return sample.memoryStale ?? sample.stale
	return sample.stale
}

function pointsFor(history: DashboardSample[], metric: Metric, now: number, windowMs: number) {
	const isCpuMetric = metric === 'cpu' || metric === 'cpuUser'
	const isMemMetric = metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal'
	const observed = new Map<number, Point>()
	let segment = 0
	let current: Point | null = null
	for (const sample of [...history].sort((left, right) => left.at - right.at)) {
		if (!Number.isFinite(sample.at) || sample.at > now) continue
		// 跳过另一指标的独立历史回填点，避免其 null 占位把本指标曲线截断。
		if (sample.seriesOnly === 'cpu' && !isCpuMetric) continue
		if (sample.seriesOnly === 'memory' && !isMemMetric) continue
		const at = metricTimestamp(sample, metric)
		if (!Number.isFinite(at) || at < now - windowMs || at > now) {
			segment++
			current = null
			continue
		}
		const source = metricSource(sample, metric)
		const interval = metricInterval(sample, metric, source)
		const stale = metricStale(sample, metric)
		const value = metricValue(sample, metric)
		// 按各指标的原始时间独立过期，避免另一来源的旧数据截短寿命或重复轮询续期。
		const expiresAt = at + (source === 'agent' ? interval * 3 : 6000)
		if (stale || sample.at > expiresAt || value === null) {
			// 明确失败的观察是断点，不能越过它推断未采集期间的指标值。
			segment++
			current = null
			continue
		}
		const point: Point = { at, value, source, interval, expiresAt, segment }
		current = point
		// HTTP 轮询会多次返回同一个 SDK 样本，统计只计算真实的采样时间点。
		// 恢复通信后重复的旧时间戳仍属于原来的线段，不能借它跨越中间的缺失观察。
		observed.set(at, { ...point, segment: observed.get(at)?.segment ?? segment })
	}
	return { points: [...observed.values()].sort((left, right) => left.at - right.at), current }
}

function domainFor(points: Point[], secondaryPoints: Point[], metric: Metric, scaleMode: ScaleMode) {
	const combined = [...points, ...secondaryPoints]
	if (!combined.length) return { min: 0, max: 1 }
	const values = combined.map((point) => point.value)
	const minimum = Math.min(...values)
	const maximum = Math.max(...values)
	const isCpu = metric === 'cpu' || metric === 'cpuUser'
	if (isCpu && scaleMode === 'baseline') return { min: 0, max: niceMaximum(maximum) }
	if (metric === 'eventLoopP99' && scaleMode === 'baseline') return { min: 0, max: niceMaximum(Math.max(maximum, 5)) }
	// 内存或 CPU 局部缩放模式在较大基数上观察细微波动；保留边距使平线与小幅起伏均清晰可见。
	const minPad = isCpu ? 0.5 : 1
	const padding = Math.max((maximum - minimum) * 0.12, maximum === minimum ? maximum * 0.05 : 0, minPad)
	return { min: Math.max(0, minimum - padding), max: maximum + padding }
}

function isDiscontinuous(previous: Point, next: Point): boolean {
	if (previous.segment !== next.segment || previous.source !== next.source) return true
	// 放宽单次轻微抖动容忍度（2.2×），避免高频 250ms 采样因轮询微抖出现虚假断线；两次漏采仍严格断线。
	return next.at - previous.at > Math.max(next.interval, previous.interval) * 2.2
}

function computePercentile(values: number[], ratio: number): number | null {
	if (!values.length) return null
	const sorted = [...values].sort((a, b) => a - b)
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))
	return sorted[index]
}

function computeDirection(points: Point[]): 'up' | 'down' | 'flat' | null {
	if (points.length < 4) return null
	const sliceSize = Math.max(1, Math.floor(points.length * 0.3))
	const headAvg = points.slice(0, sliceSize).reduce((sum, p) => sum + p.value, 0) / sliceSize
	const tailAvg = points.slice(-sliceSize).reduce((sum, p) => sum + p.value, 0) / sliceSize
	const base = Math.max(Math.abs(headAvg), 1)
	const change = (tailAvg - headAvg) / base
	if (change > 0.05) return 'up'
	if (change < -0.05) return 'down'
	return 'flat'
}

function computeTicks(
	min: number,
	max: number,
	height: number,
	unitScale: number
): { ticks: TrendTick[]; axisWidth: number } {
	if (height <= 0) return { ticks: [], axisWidth: 6 }
	const intervals = Math.max(1, height - 1)
	// 选择与行网格精确对齐的刻度行（4 等分优先，其次 2 等分或等步长），确保每个标签与曲线高度零偏差。
	const tickRows: number[] = [0]
	if (height >= 5 && intervals % 4 === 0) {
		const step = intervals / 4
		tickRows.push(step, step * 2, step * 3)
	} else if (height >= 3 && intervals % 2 === 0) {
		tickRows.push(intervals / 2)
	} else if (height >= 6) {
		const step = Math.max(2, Math.round(intervals / 3))
		for (let r = step; r < height - 1; r += step) {
			if (height - 1 - r >= 2) tickRows.push(r)
		}
	}
	if (height > 1) tickRows.push(height - 1)

	const rangeDisp = Math.max(1e-9, (max - min) * unitScale)
	const tickSpanDisp = rangeDisp / Math.max(1, tickRows.length - 1)
	const digits = Math.min(4, Math.max(1, -Math.floor(Math.log10(tickSpanDisp))))
	const format = (v: number) => (v * unitScale).toFixed(digits)

	const ticks: TrendTick[] = tickRows.map((row) => {
		const value = height === 1 ? max : max - ((max - min) * row) / intervals
		return { row, value, label: format(value) }
	})
	const axisWidth = Math.max(6, ...ticks.map((tick) => tick.label.length))
	return { ticks, axisWidth }
}

function defaultToneFor(metric: Metric): TrendTone {
	if (metric === 'rss') return 'memory'
	if (metric === 'eventLoopP99') return 'warning'
	return 'accent'
}

function valueTone(metric: Metric, value: number): TrendTone {
	if (metric === 'cpu') {
		if (value >= 95) return 'danger'
		if (value >= 80) return 'warning'
		return 'accent'
	}
	if (metric === 'eventLoopP99') {
		if (value >= 100) return 'danger'
		if (value >= 50) return 'warning'
		return 'good'
	}
	return defaultToneFor(metric)
}

function compactSpans(cells: Array<{ char: string; tone?: TrendTone }>): TrendSpan[] {
	const spans: TrendSpan[] = []
	for (const cell of cells) {
		const last = spans.at(-1)
		if (last && last.tone === cell.tone) last.text += cell.char
		else spans.push({ text: cell.char, tone: cell.tone })
	}
	return spans
}

function overlayReferences(
	baseRows: string[],
	cellTones: (TrendTone | undefined)[][],
	metric: Metric,
	min: number,
	max: number,
	average: number | null,
	height: number,
	width: number,
	showReferenceLines: boolean
): TrendSpan[][] {
	const range = Math.max(1e-9, max - min)
	const rowOf = (val: number) => Math.max(0, Math.min(height - 1, Math.round(((max - val) / range) * (height - 1))))
	const warnRow = showReferenceLines && metric === 'cpu' && min < 80 && max >= 80 ? rowOf(80) : -1
	const avgRow = showReferenceLines && average !== null && height >= 4 ? rowOf(average) : -1

	return baseRows.map((row, r) => {
		const cells: Array<{ char: string; tone?: TrendTone }> = []
		for (let c = 0; c < width; c++) {
			const ch = row[c] ?? ' '
			if (ch !== ' ') {
				cells.push({ char: ch, tone: cellTones[r]?.[c] })
			} else if (r === warnRow) {
				cells.push({ char: '┄', tone: 'warning' })
			} else if (r === avgRow && avgRow !== warnRow) {
				cells.push({ char: '┈', tone: 'muted' })
			} else {
				cells.push({ char: ' ', tone: undefined })
			}
		}
		return compactSpans(cells)
	})
}

function rasterizeBraille(
	points: Point[],
	secondaryPoints: Point[],
	metric: Metric,
	now: number,
	windowMs: number,
	width: number,
	height: number,
	min: number,
	max: number,
	average: number | null,
	showReferenceLines: boolean,
	areaFill = false
): { rows: string[]; styledRows: TrendSpan[][] } {
	if (!width || !height) {
		return {
			rows: Array.from({ length: height }, () => ''),
			styledRows: Array.from({ length: height }, () => []),
		}
	}
	const pixelW = width * 2
	const pixelH = height * 4
	const range = Math.max(1e-9, max - min)
	const pxFor = (at: number) =>
		pixelW <= 1 ? 0 : Math.max(0, Math.min(pixelW - 1, Math.round(((at - (now - windowMs)) / windowMs) * (pixelW - 1))))
	const pyFor = (value: number) =>
		pixelH <= 1 ? 0 : Math.max(0, Math.min(pixelH - 1, Math.round(((max - value) / range) * (pixelH - 1))))

	const primaryMask: number[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => 0))
	const secondaryMask: number[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => 0))
	const fillMask: number[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => 0))
	const surfacePy: Array<number | undefined> = Array.from({ length: pixelW }, () => undefined)
	const cellPeak: number[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => -1))

	const plotDot = (maskGrid: number[][], px: number, py: number, peakValue?: number, recordSurface = false) => {
		if (px < 0 || px >= pixelW || py < 0 || py >= pixelH) return
		const cx = px >> 1
		const cy = py >> 2
		maskGrid[cy][cx] |= BRAILLE_BITS[px & 1][py & 3]
		if (peakValue !== undefined && peakValue > cellPeak[cy][cx]) {
			cellPeak[cy][cx] = peakValue
		}
		const cur = surfacePy[px]
		if (recordSurface && (cur === undefined || py < cur)) {
			surfacePy[px] = py
		}
	}

	// Bresenham 子像素直线光栅化：即使在 5 秒采样间隔下也能连成细腻连续曲线，消除孤立点。
	const drawLine = (
		maskGrid: number[][],
		x0: number,
		y0: number,
		x1: number,
		y1: number,
		peakValue?: number,
		recordSurface = false
	) => {
		let cx = x0
		let cy = y0
		const dx = Math.abs(x1 - x0)
		const dy = Math.abs(y1 - y0)
		const sx = x0 < x1 ? 1 : -1
		const sy = y0 < y1 ? 1 : -1
		let err = dx - dy
		while (true) {
			plotDot(maskGrid, cx, cy, peakValue, recordSurface)
			if (cx === x1 && cy === y1) break
			const e2 = err * 2
			if (e2 > -dy) {
				err -= dy
				cx += sx
			}
			if (e2 < dx) {
				err += dx
				cy += sy
			}
		}
	}

	const drawSeries = (series: Point[], maskGrid: number[][], trackPeak: boolean) => {
		interface ColumnBucket {
			segment: number
			px: number
			firstPy: number
			minPy: number
			maxPy: number
			lastPy: number
			maxValue: number
		}
		const buckets: ColumnBucket[] = []
		let previousRaw: Point | undefined
		let seg = 0
		for (const point of series) {
			if (previousRaw && isDiscontinuous(previousRaw, point)) seg++
			const px = pxFor(point.at)
			const py = pyFor(point.value)
			const prevBucket = buckets.at(-1)
			// 同子像素列内记录 min-max 包络，防止密集采样或窄屏下瞬时尖峰被吞掉。
			if (prevBucket && prevBucket.segment === seg && prevBucket.px === px) {
				prevBucket.minPy = Math.min(prevBucket.minPy, py)
				prevBucket.maxPy = Math.max(prevBucket.maxPy, py)
				prevBucket.lastPy = py
				prevBucket.maxValue = Math.max(prevBucket.maxValue, point.value)
			} else {
				buckets.push({
					segment: seg,
					px,
					firstPy: py,
					minPy: py,
					maxPy: py,
					lastPy: py,
					maxValue: point.value,
				})
			}
			previousRaw = point
		}

		let prev: ColumnBucket | undefined
		for (const bucket of buckets) {
			const peakVal = trackPeak ? bucket.maxValue : undefined
			for (let py = bucket.minPy; py <= bucket.maxPy; py++) {
				plotDot(maskGrid, bucket.px, py, peakVal, trackPeak)
			}
			if (prev && prev.segment === bucket.segment) {
				const linePeak = trackPeak ? Math.max(prev.maxValue, bucket.maxValue) : undefined
				drawLine(maskGrid, prev.px, prev.lastPy, bucket.px, bucket.firstPy, linePeak, trackPeak)
			}
			prev = bucket
		}
	}

	drawSeries(points, primaryMask, true)
	if (secondaryPoints.length) drawSeries(secondaryPoints, secondaryMask, false)

	// 面积阴影仅沿真实有样本的子像素偶数列隔行点绘，既提供立体层次又保留缺失段诚实留白。
	if (areaFill) {
		for (let px = 0; px < pixelW; px += 2) {
			const topPy = surfacePy[px]
			if (topPy === undefined) continue
			for (let py = topPy + 2; py < pixelH; py += 2) {
				plotDot(fillMask, px, py)
			}
		}
	}

	const fillTone: TrendTone =
		metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal' ? 'memoryFill' : 'accentFill'
	const rows: string[] = []
	const cellTones: (TrendTone | undefined)[][] = []
	for (let r = 0; r < height; r++) {
		let rowText = ''
		const rowTones: (TrendTone | undefined)[] = []
		for (let c = 0; c < width; c++) {
			const pBits = primaryMask[r][c]
			const sBits = secondaryMask[r][c]
			const fBits = fillMask[r][c]
			if (pBits !== 0) {
				rowText += String.fromCharCode(0x2800 + (pBits | sBits))
				rowTones.push(valueTone(metric, cellPeak[r][c]))
			} else if (sBits !== 0) {
				rowText += String.fromCharCode(0x2800 + sBits)
				rowTones.push('secondary')
			} else if (fBits !== 0) {
				rowText += String.fromCharCode(0x2800 + fBits)
				rowTones.push(fillTone)
			} else {
				rowText += ' '
				rowTones.push(undefined)
			}
		}
		rows.push(rowText)
		cellTones.push(rowTones)
	}

	const styledRows = overlayReferences(
		rows,
		cellTones,
		metric,
		min,
		max,
		average,
		height,
		width,
		showReferenceLines && points.length > 0
	)
	return { rows, styledRows }
}

function rasterizeBoxOrAscii(
	points: Point[],
	metric: Metric,
	style: 'box' | 'ascii',
	now: number,
	windowMs: number,
	width: number,
	height: number,
	min: number,
	max: number,
	average: number | null,
	showReferenceLines: boolean
): { rows: string[]; styledRows: TrendSpan[][] } {
	const glyphs = style === 'ascii' ? ASCII_GLYPHS : BOX_GLYPHS
	const grid: (number | null)[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => null))
	const cellPeak: number[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => -1))
	if (!width || !height) {
		return {
			rows: grid.map(() => ''),
			styledRows: grid.map(() => []),
		}
	}
	const range = Math.max(1e-9, max - min)
	const xFor = (at: number) =>
		width <= 1 ? 0 : Math.max(0, Math.min(width - 1, Math.round(((at - (now - windowMs)) / windowMs) * (width - 1))))
	const yFor = (value: number) =>
		height <= 1 ? 0 : Math.max(0, Math.min(height - 1, Math.round(((max - value) / range) * (height - 1))))
	const drawable: Point[] = []
	let previousRaw: Point | undefined
	let segment = 0
	for (const point of points) {
		// 连续性必须先按真实相邻采样判断；列压缩后的代表点可能相隔多个正常采集周期。
		if (previousRaw && isDiscontinuous(previousRaw, point)) segment++
		const representative = { ...point, segment }
		const previousDrawn = drawable.at(-1)
		// 框线模式下同一连续段的一列只画最后一个真实值，避免密集采样在单列反复折返形成竖刺。
		if (previousDrawn?.segment === segment && xFor(previousDrawn.at) === xFor(point.at))
			drawable[drawable.length - 1] = representative
		else drawable.push(representative)
		previousRaw = point
	}
	const edge = (x: number, y: number, nextX: number, nextY: number, val: number) => {
		const direction = nextX > x ? EAST : nextX < x ? WEST : nextY > y ? SOUTH : NORTH
		const opposite = direction === EAST ? WEST : direction === WEST ? EAST : direction === SOUTH ? NORTH : SOUTH
		grid[y][x] = (grid[y][x] ?? 0) | direction
		grid[nextY][nextX] = (grid[nextY][nextX] ?? 0) | opposite
		cellPeak[y][x] = Math.max(cellPeak[y][x], val)
		cellPeak[nextY][nextX] = Math.max(cellPeak[nextY][nextX], val)
	}
	let previous: Point | undefined
	for (const point of drawable) {
		const x = xFor(point.at)
		const y = yFor(point.value)
		grid[y][x] ??= 0
		cellPeak[y][x] = Math.max(cellPeak[y][x], point.value)
		if (previous && previous.segment === point.segment) {
			const fromX = xFor(previous.at)
			const fromY = yFor(previous.value)
			const segPeak = Math.max(previous.value, point.value)
			let cursorY = fromY
			for (let cursorX = fromX; cursorX < x; cursorX++) {
				const nextY = Math.round(fromY + ((y - fromY) * (cursorX + 1 - fromX)) / (x - fromX))
				edge(cursorX, cursorY, cursorX + 1, cursorY, segPeak)
				while (cursorY !== nextY) {
					const step = Math.sign(nextY - cursorY)
					edge(cursorX + 1, cursorY, cursorX + 1, cursorY + step, segPeak)
					cursorY += step
				}
			}
			while (cursorY !== y) {
				const step = Math.sign(y - cursorY)
				edge(x, cursorY, x, cursorY + step, segPeak)
				cursorY += step
			}
		}
		previous = point
	}
	const rows = grid.map((row) => row.map((mask) => (mask === null ? ' ' : glyphs[mask])).join(''))
	const cellTones = grid.map((row, r) =>
		row.map((mask, c) => (mask === null ? undefined : valueTone(metric, cellPeak[r][c])))
	)
	const styledRows = overlayReferences(
		rows,
		cellTones,
		metric,
		min,
		max,
		average,
		height,
		width,
		showReferenceLines && points.length > 0
	)
	return { rows, styledRows }
}

/** 仅计算坐标轴标签宽度而不执行网格光栅化，供视图层单次调用 trendChart 时预留精确绘图宽度。 */
export function estimateAxisWidth(
	history: DashboardSample[],
	metric: Metric,
	now: number,
	height: number,
	options: TrendOptions = {}
): number {
	const windowMs: TimeWindowMs = options.windowMs ?? DEFAULT_WINDOW_MS
	const scaleMode: ScaleMode = options.scaleMode ?? 'baseline'
	const unitScale =
		options.unitScale ?? (metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal' ? 1 / (1024 * 1024) : 1)
	const { points } = pointsFor(history, metric, now, windowMs)
	const secondaryPoints = options.secondaryMetric
		? pointsFor(history, options.secondaryMetric, now, windowMs).points
		: []
	const { min, max } = domainFor(points, secondaryPoints, metric, scaleMode)
	return computeTicks(min, max, Math.max(0, Math.floor(height)), unitScale).axisWidth
}

/**
 * 渲染固定网格大小的实时趋势图。
 * 默认使用 Braille 2×4 高分辨率连续光栅化（4× 垂直精度 + 尖峰包络），
 * 支持切换 box/ascii 降级、1m/5m/15m 窗口、CPU 0-基线与局部放大，以及双系列叠加。
 */
export function trendChart(
	history: DashboardSample[],
	metric: Metric,
	now: number,
	width: number,
	height: number,
	options: TrendOptions = {}
): TrendChart {
	const style: ChartStyle = options.style ?? 'braille'
	const windowMs: TimeWindowMs = options.windowMs ?? DEFAULT_WINDOW_MS
	const scaleMode: ScaleMode = options.scaleMode ?? 'baseline'
	const unitScale =
		options.unitScale ?? (metric === 'rss' || metric === 'heapUsed' || metric === 'heapTotal' ? 1 / (1024 * 1024) : 1)
	const showReferenceLines = options.showReferenceLines ?? true
	const columns = Math.max(0, Math.floor(Number.isFinite(width) ? width : 0))
	const rows = Math.max(0, Math.floor(Number.isFinite(height) ? height : 0))

	const { points, current } = pointsFor(history, metric, now, windowMs)
	const secondaryPoints = options.secondaryMetric
		? pointsFor(history, options.secondaryMetric, now, windowMs).points
		: []
	const { min, max } = domainFor(points, secondaryPoints, metric, scaleMode)
	const values = points.map((point) => point.value)
	const average = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
	const peak = values.length ? Math.max(...values) : null
	const p95 = computePercentile(values, 0.95)
	const trendDirection = computeDirection(points)
	const { ticks, axisWidth } = computeTicks(min, max, rows, unitScale)

	const rendered =
		style === 'braille'
			? rasterizeBraille(
					points,
					secondaryPoints,
					metric,
					now,
					windowMs,
					columns,
					rows,
					min,
					max,
					average,
					showReferenceLines,
					options.areaFill ?? false
				)
			: rasterizeBoxOrAscii(points, metric, style, now, windowMs, columns, rows, min, max, average, showReferenceLines)

	return {
		rows: rendered.rows,
		styledRows: rendered.styledRows,
		ticks,
		axisWidth,
		min,
		max,
		current: current && now <= current.expiresAt ? current.value : null,
		average,
		p95,
		peak,
		trendDirection,
		sampleCount: points.length,
		style,
		windowMs,
	}
}
