import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
	testDir: './e2e',
	testMatch: ['council.spec.ts', 'local-access.spec.ts'],
	workers: 1,
	use: {
		baseURL: 'http://127.0.0.1:5198',
		...devices['Desktop Chrome'],
		channel: process.env.PLAYWRIGHT_CHANNEL,
		trace: 'retain-on-failure'
	},
	webServer: [
		{ command: 'node e2e/fixtures/council-api.mjs', port: 3038, reuseExistingServer: false },
		{
			command: 'node build/index.js',
			port: 5198,
			reuseExistingServer: false,
			env: {
				PUBLIC_API_BASE_URL: 'http://127.0.0.1:3038',
				HOST: '127.0.0.1',
				PORT: '5198',
				ORIGIN: 'http://127.0.0.1:5198'
			}
		}
	]
});
