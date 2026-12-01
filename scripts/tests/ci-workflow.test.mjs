import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'

const root = path.resolve(import.meta.dirname, '../..')

test('CI workflow enforces unit tests, coverage thresholds, strict typecheck, Rust tests, and E2E', () => {
	const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')
	assert.match(ci, /branches:\s*\[master,\s*dev\]/)
	assert.match(ci, /pnpm run lint/)
	assert.match(ci, /pnpm run typecheck/)
	assert.match(ci, /pnpm run test:packaging/)
	assert.match(ci, /pnpm run test:coverage/)
	assert.match(ci, /node --test agent\/tests\/build-script\.test\.cjs/)
	assert.match(ci, /cargo test --locked --manifest-path agent\/Cargo\.toml/)
	assert.match(ci, /vitest\.e2e\.config\.ts/)
	assert.match(ci, /GITHUB_STEP_SUMMARY/)
})

test('release workflow gates npm publish on lint, typecheck, unit tests, coverage, Rust tests, and E2E', () => {
	const release = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8')
	const publishIdx = release.indexOf('pnpm publish')
	assert.ok(publishIdx > 0, 'release workflow must retain npm publish step')
	const beforePublish = release.slice(0, publishIdx)
	for (const required of [
		'cargo test --locked',
		'pnpm run lint',
		'pnpm run typecheck',
		'pnpm run test:packaging',
		'pnpm run test:coverage',
		'node --test agent/tests/build-script.test.cjs',
		'vitest.e2e.config.ts',
	]) {
		assert.ok(beforePublish.includes(required), `release.yml must run "${required}" before npm publish`)
	}
})

test('all workspace packages declare non-zero Vitest coverage thresholds', () => {
	for (const rel of [
		'packages/shared/vitest.config.ts',
		'packages/node/vitest.config.ts',
		'packages/node-cli/vitest.config.ts',
	]) {
		const content = readFileSync(path.join(root, rel), 'utf8')
		assert.match(content, /thresholds:\s*\{[\s\S]*lines:\s*[1-9]\d*/, `${rel} must define non-zero line threshold`)
	}
})
