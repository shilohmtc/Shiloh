const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { renderMyShilohPage } = require('../src/presentation/myShilohPwa');
const { renderContact } = require('../src/services/publicWebsite');

for (const width of [390, 1440]) {
  test(`holiday closure and Reception details at ${width}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto('/iframe.html?id=public-website-production-pages--contact&viewMode=story', { waitUntil: 'networkidle' });
    const notice = page.getByRole('region', { name: 'Closed for the holiday season' });
    await expect(notice).toContainText('We’ll share our confirmed reopening date here. Thank you for your support, and happy holidays!');
    await expect(notice).not.toContainText(/37 Jacobs Street|68 Du Preez Street|January 2027/);
    await expect(notice.getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Opening hours' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: /Get directions/i })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Call Reception' })).toHaveAttribute('href', 'tel:+27662399138');
    await expect(page.getByRole('link', { name: 'WhatsApp Reception' })).toHaveAttribute('href', 'https://wa.me/27662399138');
    await expect(page.getByRole('heading', { name: 'Great neighbours make life more beautiful.' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const axe = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(axe.violations.filter(v => ['serious', 'critical'].includes(v.impact))).toEqual([]);
    await page.screenshot({ path: info.outputPath(`arrival-contact-${width}.png`), fullPage: true });
  });
}

for (const copyFails of [false, true]) test(`treatment handoff retains instructions when clipboard ${copyFails ? 'fails' : 'works'}`, async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(fails => {
    Object.defineProperty(navigator, 'userAgent', { value: 'iPhone Safari', configurable: true });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async value => {
      if (fails) throw Error('Clipboard unavailable');
      window.copiedTreatmentCode = value;
    } } });
  }, copyFails);
  await page.route('**/my-shiloh/api/**', route => route.fulfill({ json: {} }));
  await page.goto('/iframe.html?id=client-my-shiloh-pwa--website-treatment-handoff&viewMode=story&service=103#book-online', { waitUntil: 'networkidle' });
  await page.locator('[data-install-gate]').waitFor({ state: 'attached' });
  await page.addScriptTag({ url: '/my-shiloh/assets/app.js' });
  const handoff = page.locator('[data-website-treatment-handoff]');
  await expect(handoff).toContainText('Signature Pedicure');
  await expect(handoff).toContainText('Sign in if asked');
  await expect(handoff).toContainText('Have a treatment code?');
  await expect(handoff).toContainText('Continue treatment');
  await expect(handoff).toContainText('New to My Shiloh? Keep this code');
  await handoff.getByRole('button', { name: 'Copy treatment code' }).click();
  await expect(page.locator('[data-copy-treatment-status]')).toContainText(copyFails ? 'Copy or note code 103 manually' : 'Code copied.');
  if (!copyFails) expect(await page.evaluate(() => window.copiedTreatmentCode)).toBe('103');
  await expect(page.locator('.website-treatment-code')).toContainText('103');
  await expect(page.locator('[data-app-frame]')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const axe = await new AxeBuilder({ page }).include('[data-install-gate]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(axe.violations.filter(v => ['serious', 'critical'].includes(v.impact))).toEqual([]);
  await page.screenshot({ path: info.outputPath(`handoff-copy-${copyFails ? 'manual' : 'success'}.png`), fullPage: true });
  await page.getByRole('button', { name: 'New here? Show install steps' }).click();
  await expect(page.locator('[data-install-sheet]')).toBeVisible();
});

test('public holiday closure and treatment fallback remain readable without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.route('**/*', route => route.abort());
  await page.route('https://synthetic.shiloh.test/no-script-contact', route => route.fulfill({ contentType: 'text/html', body: renderContact() }));
  await page.goto('https://synthetic.shiloh.test/no-script-contact');
  const notice = page.getByRole('region', { name: 'Closed for the holiday season' });
  await expect(notice).toContainText('We’ll share our confirmed reopening date here. Thank you for your support, and happy holidays!');
  await expect(notice).not.toContainText(/37 Jacobs Street|68 Du Preez Street|January 2027/);
  await expect(page.getByRole('link', { name: 'Call Reception' })).toHaveAttribute('href', 'tel:+27662399138');
  await expect(page.getByRole('link', { name: /Get directions/i })).toHaveCount(0);
  await page.route('https://synthetic.shiloh.test/no-script-app', route => route.fulfill({ contentType: 'text/html', body: renderMyShilohPage({ catalogue: [{ id: 103, name: 'Synthetic treatment', category: 'Massage', price: '250', duration: '30 min' }], selectedServiceId: '103' }) }));
  await page.goto('https://synthetic.shiloh.test/no-script-app');
  await expect(page.locator('noscript section')).toContainText('Treatment code: 103');
  await expect(page.locator('noscript section')).toContainText('Enable JavaScript');
  await expect(page.locator('noscript section')).toContainText('Have a treatment code?');
  await expect(page.locator('noscript a')).toBeVisible();
  await context.close();
});
