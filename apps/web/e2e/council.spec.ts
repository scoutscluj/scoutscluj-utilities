import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
	await request.post('http://127.0.0.1:3038/test/reset');
});

for (const mobile of [false, true]) {
	test(`superadministrator manages council membership (${mobile ? 'mobile' : 'desktop'})`, async ({
		page
	}) => {
		if (mobile) await page.setViewportSize({ width: 390, height: 844 });
		await page
			.context()
			.addCookies([{ name: 'scoutscluj_session', value: 'super', url: 'http://127.0.0.1:5198' }]);
		await page.goto('/admin/council');
		await expect(
			page.getByRole('heading', { name: 'Consiliul Centrului Local', exact: true })
		).toBeVisible();
		await page.getByLabel('Caută după nume').fill('Membru');
		await page
			.getByRole('combobox', { name: 'Membru', exact: true })
			.selectOption({ label: 'Membru de test' });
		await page.getByRole('button', { name: 'Adaugă în consiliu' }).click();
		await expect(
			page.getByText('Membrul a fost adăugat în consiliu.', { exact: true })
		).toBeVisible();
		await expect(page.getByText('Acces activ', { exact: true })).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
		).toBe(true);
		await page.screenshot({ path: test.info().outputPath('council.png'), fullPage: true });
		await page.getByRole('button', { name: 'Încheie mandatul' }).click();
		await expect(page.getByText('Nu există mandate de consiliu.', { exact: false })).toBeVisible();
	});
}

test('council can view the roster but cannot manage membership or technical roles', async ({
	page
}) => {
	await page
		.context()
		.addCookies([{ name: 'scoutscluj_session', value: 'council', url: 'http://127.0.0.1:5198' }]);
	await page.goto('/admin/council');
	await expect(
		page.getByRole('heading', { name: 'Consiliul Centrului Local', exact: true })
	).toBeVisible();
	await expect(page.getByRole('button', { name: 'Adaugă în consiliu' })).toHaveCount(0);
	await expect(page.getByRole('link', { name: 'Utilizatori', exact: true })).toHaveCount(0);
	const response = await page.goto('/admin/users');
	expect(response?.status()).toBe(403);
});

test('ordinary members cannot open council management', async ({ page }) => {
	await page
		.context()
		.addCookies([{ name: 'scoutscluj_session', value: 'ordinary', url: 'http://127.0.0.1:5198' }]);
	const response = await page.goto('/admin/council');
	expect(response?.status()).toBe(403);
});
