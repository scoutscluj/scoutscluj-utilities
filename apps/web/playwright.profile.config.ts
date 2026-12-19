import { defineConfig } from '@playwright/test';
import base from './playwright.membership.config';

export default defineConfig({
	...base,
	webServer: Array.isArray(base.webServer)
		? base.webServer.map((server) =>
				server.port === 5182 ? { ...server, env: { ...server.env, MCP_ENABLED: 'true' } } : server
			)
		: base.webServer,
	testMatch: ['profile.spec.ts'],
	use: { ...base.use, channel: process.env.PLAYWRIGHT_CHANNEL }
});
