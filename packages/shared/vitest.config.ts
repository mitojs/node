import { defineConfig } from 'vitest/config'
export default defineConfig({
	test: {
		globals: true,
		environment: 'node',
		coverage: {
			provider: 'v8',
			reporter: ['text', 'json-summary', 'html', 'lcov'],
			include: ['src/**/*.ts'],
			exclude: ['src/**/__test__/**'],
			reportsDirectory: '../../docs/reports/coverage/shared',
			thresholds: {
				lines: 90,
				statements: 90,
				functions: 90,
				branches: 80,
			},
		},
	},
})
