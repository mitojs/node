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

test('release workflow gates Changesets publish and GitHub Release on full verification', () => {
	const release = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8')
	const publishIdx = release.indexOf('changesets/action/publish@v2')
	assert.ok(publishIdx > 0, 'release workflow must publish via changesets/action/publish@v2')
	const beforePublish = release.slice(0, publishIdx)
	for (const required of [
		'cargo test --locked',
		'pnpm run lint',
		'pnpm run typecheck',
		'pnpm run test:packaging',
		'pnpm run test:coverage',
		'node --test agent/tests/build-script.test.cjs',
		'vitest.e2e.config.ts',
		'pnpm run pack:local',
		'fetch-depth: 0',
		'pnpm changeset_version --git-push',
		'pnpm changeset_version --beta --git-push',
	]) {
		assert.ok(beforePublish.includes(required), `release.yml must run "${required}" before npm publish`)
	}
	assert.match(
		release,
		/contents:\s*write/,
		'release.yml must grant contents: write for version push and GitHub Releases'
	)
	assert.match(
		release,
		/CHANGESET_READ_REPO_TOKEN:\s*Bearer \$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/,
		'release.yml must reuse secrets.GITHUB_TOKEN with Bearer prefix for changesets-toolkit author lookup'
	)
	const publishSection = release.slice(publishIdx)
	assert.match(publishSection, /script:\s*pnpm changeset_publish/)
	assert.match(publishSection, /github-token:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/)
	assert.doesNotMatch(
		publishSection,
		/mitojs-node-shared/,
		'release.yml must not publish private package @mitojs/node-shared'
	)

	const beta = readFileSync(path.join(root, '.github/workflows/release-beta.yml'), 'utf8')
	assert.match(beta, /contents:\s*write/)
	assert.match(beta, /uses:\s*\.\/\.github\/workflows\/release\.yml/)
	assert.match(beta, /channel:\s*beta/)
	assert.match(beta, /secrets:\s*inherit/)
})

test('every npm release mirrors its channel to GitHub Packages and links both packages to this repository', () => {
	const workflow = (file) => readFileSync(path.join(root, '.github/workflows', file), 'utf8')
	const release = workflow('release.yml')
	const mirror = release.indexOf('node scripts/mirror-packages.mjs')
	assert.ok(mirror > release.indexOf('uses: changesets/action/publish@v2'), 'mirror after publishing to npm')
	const mirrorStep = release.slice(release.lastIndexOf('- name:', mirror), mirror + 80)
	assert.match(mirrorStep, /inputs\.channel == 'beta' && 'beta' \|\| 'latest'/)
	assert.match(mirrorStep, /secrets\.GITHUB_TOKEN/)
	assert.match(mirrorStep, /npm\.pkg\.github\.com\/:_authToken=/)
	const mirrorJob = release.slice(release.indexOf('\n  mirror:'))
	assert.match(mirrorJob, /needs: packages/)
	assert.match(mirrorJob, /if: inputs\.publish/)
	assert.match(mirrorJob, /ref: \$\{\{ needs\.packages\.outputs\.release_commit \}\}/)
	assert.match(mirrorJob, /contents: read\s+packages: write/)
	assert.doesNotMatch(mirrorJob, /secrets\.NPM_TOKEN/)
	for (const file of ['release.yml', 'release-beta.yml']) assert.match(workflow(file), /packages:\s*write/)
	for (const directory of ['node', 'node-cli']) {
		const { repository } = JSON.parse(readFileSync(path.join(root, 'packages', directory, 'package.json'), 'utf8'))
		assert.equal(repository?.url, 'git+https://github.com/mitojs/node.git')
		assert.equal(repository.directory, `packages/${directory}`)
	}
})

test('changesets-toolkit config and workspace privacy ensure only @mitojs/node and @mitojs/node-cli are publishable', () => {
	const changesetConfig = JSON.parse(readFileSync(path.join(root, '.changeset/config.json'), 'utf8'))
	assert.deepEqual(changesetConfig.changelog, ['changesets-toolkit/dist/changelog.js', {}])
	assert.deepEqual(changesetConfig.commit, ['changesets-toolkit/dist/commit.js', {}])
	assert.equal(
		changesetConfig.format,
		false,
		'.changeset/config.json must disable @changesets/format auto-biome (upstream invokes @biomejs/biome instead of biome)'
	)
	assert.equal(changesetConfig.baseBranch, 'master')
	assert.equal(changesetConfig.access, 'public')
	for (const ignored of ['@mitojs/node-shared', '@mono/tsconfig', '@mono/react-19']) {
		assert.ok(
			Array.isArray(changesetConfig.ignore) && changesetConfig.ignore.includes(ignored),
			`.changeset/config.json must ignore internal package ${ignored}`
		)
	}

	for (const rel of ['packages/shared/package.json', 'utils/tsconfig/package.json', 'app/react-19/package.json']) {
		const pkg = JSON.parse(readFileSync(path.join(root, rel), 'utf8'))
		assert.equal(pkg.private, true, `${rel} must be marked private so changeset publish skips it`)
		assert.equal(pkg.publishConfig, undefined, `private ${rel} must not declare publishConfig`)
	}

	for (const rel of ['packages/node/package.json', 'packages/node-cli/package.json']) {
		const pkg = JSON.parse(readFileSync(path.join(root, rel), 'utf8'))
		assert.notEqual(pkg.private, true, `${rel} must remain publishable`)
		for (const field of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
			assert.equal(
				pkg[field]?.['@mitojs/node-shared'],
				undefined,
				`${rel} must not list private @mitojs/node-shared in ${field}`
			)
		}
		assert.ok(
			pkg.devDependencies?.['@mitojs/node-shared'],
			`${rel} should retain @mitojs/node-shared in devDependencies for workspace builds and tests`
		)
	}

	const commitlint = readFileSync(path.join(root, 'commitlint.config.js'), 'utf8')
	assert.match(
		commitlint,
		/'changeset'/,
		'commitlint.config.js must allow the changeset scope used by changesets-toolkit'
	)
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
