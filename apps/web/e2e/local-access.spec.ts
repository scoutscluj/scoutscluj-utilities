import { expect, test } from '@playwright/test';

test.beforeEach(async ({ request }) => {
	await request.post('http://127.0.0.1:3038/test/reset');
});

for (const mobile of [false, true]) {
	test(`approves an external identity before login and revokes access (${mobile ? 'mobile' : 'desktop'})`, async ({
		page
	}) => {
		if (mobile) await page.setViewportSize({ width: 390, height: 844 });
		await page
			.context()
			.addCookies([{ name: 'scoutscluj_session', value: 'super', url: 'http://127.0.0.1:5198' }]);
		await page.goto('/admin/users');
		await page.getByRole('link', { name: 'Acces din alte centre', exact: true }).click();
		await expect(
			page.getByRole('heading', { name: 'Acces pentru persoane din alte centre' })
		).toBeVisible();
		await expect(page.getByText('Nu există persoane cu acces local aprobat.')).toBeVisible();
		await page.getByLabel('ID din Membri Scout').fill('RO-99181');
		await page.getByRole('button', { name: 'Verifică persoana' }).click();
		await expect(page.getByRole('heading', { name: 'Lider de test', exact: true })).toBeVisible();
		await expect(page.getByText('Deva · ID Orgo 99181 · RO-99181', { exact: true })).toBeVisible();
		await page.getByLabel('Încadrare locală').selectOption('lideri');
		await page.getByLabel('Motivul accesului').fill('Lider la temerari în Cluj');
		await page.getByRole('button', { name: 'Acordă acces pentru Lider de test' }).click();
		await expect(page.getByText('Acces aprobat', { exact: true })).toBeVisible();
		await expect(
			page.getByText('În așteptarea primei autentificări', { exact: false })
		).toBeVisible();
		await expect(page.getByRole('link', { name: 'Fișă și responsabilități' })).toHaveAttribute(
			'href',
			'/units/11111111-1111-4111-8111-111111111111'
		);
		await page.reload();
		await expect(page.getByText('Acces aprobat', { exact: true })).toBeVisible();
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
		).toBe(true);
		await page.screenshot({
			path: test.info().outputPath(`local-access-${mobile ? 'mobile' : 'desktop'}.png`),
			fullPage: true
		});
		await page.getByRole('button', { name: 'Retrage accesul', exact: true }).click();
		await expect(page.getByRole('dialog')).toBeVisible();
		await page.getByRole('button', { name: 'Anulează', exact: true }).click();
		await expect(page.getByText('Acces aprobat', { exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Retrage accesul', exact: true }).click();
		await page.getByRole('button', { name: 'Confirmă retragerea accesului' }).click();
		await expect(page.getByText('Acces retras', { exact: true })).toBeVisible();
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.reload();
		await expect(page.getByText('Acces retras', { exact: true })).toBeVisible();
	});
}

test('shows an identity verification error without exposing an approval form', async ({ page }) => {
	await page
		.context()
		.addCookies([{ name: 'scoutscluj_session', value: 'super', url: 'http://127.0.0.1:5198' }]);
	await page.goto('/admin/users/local-access');
	await page.getByLabel('ID din Membri Scout').fill('missing');
	await page.getByRole('button', { name: 'Verifică persoana' }).click();
	await expect(page.getByRole('alert')).toContainText('Persoana nu a fost găsită');
	await expect(page.getByLabel('Motivul accesului')).toHaveCount(0);
});

test('council members cannot administer individual external approvals', async ({ page }) => {
	await page
		.context()
		.addCookies([{ name: 'scoutscluj_session', value: 'council', url: 'http://127.0.0.1:5198' }]);
	const response = await page.goto('/admin/users/local-access');
	expect(response?.status()).toBe(403);
});
