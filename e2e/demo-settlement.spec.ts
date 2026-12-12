import { expect, test } from '@playwright/test';

test('the bundled demo ledger produces a payment plan', async ({ page }) => {
  await page.goto('/');
  const [ledger] = await Promise.all([
    page.waitForResponse('**/api/ledger?gameId=demo'),
    page.getByRole('button', { name: /run with demo data/ }).click(),
  ]);
  expect(await ledger.headerValue('x-demo-source')).toBe('fixture');

  const payments = page.getByRole('region', { name: /^payments/ }).getByRole('listitem');
  await expect(payments).toHaveCount(6);
  await expect(payments.filter({ hasText: /Andrew\s*→\s*Kevin/ })).toContainText('$425.00');
});

test('finalization binds the displayed header unit even without a manual override', async ({ page }) => {
  await page.route('**/api/ledger?gameId=fixture', (route) => route.fulfill({
    headers: { 'X-Pokernow-Cents': 'true' },
    body: [
      'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net',
      'Alex,a,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,500,200,0,-300',
      'Bea,b,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,500,800,0,300',
    ].join('\n'),
  }));
  await page.route('**/api/games', (route) => route.fulfill({ status: 409, json: { error: 'fixture' } }));
  await page.goto('/#' + btoa(JSON.stringify({ g: 'fixture' })));
  await expect(page.getByRole('region', { name: /^payments/ })).toContainText('$3.00');
  await page.getByRole('button', { name: /^Finalize the plan/ }).click();
  const submitted = page.waitForRequest('**/api/games');
  await page.getByRole('alertdialog').getByRole('button', { name: 'finalize' }).click();
  expect((await submitted).postDataJSON()).toMatchObject({
    unitOverride: 'cents',
    unitProvenance: 'header',
    confirmedPayments: [['a', 'b', 300, false]],
  });
});

test('a merge keeps the inherited rail and lets the merged player clear a private rule', async ({ page }) => {
  await page.route('**/api/ledger?gameId=fixture', (route) => route.fulfill({
    headers: { 'X-Pokernow-Cents': 'true' },
    body: [
      'player_nickname,player_id,session_start_at,session_end_at,buy_in,buy_out,stack,net',
      'Alex,a,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,10000,6000,0,-4000',
      'Extra,x,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,10000,4000,0,-6000',
      'Bea,b,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,10000,20000,0,10000',
      'Cal,c,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,10000,10000,0,0',
      'Dan,d,2026-01-01T00:00:00Z,2026-01-01T01:00:00Z,10000,10000,0,0',
    ].join('\n'),
  }));
  await page.goto('/#' + btoa(JSON.stringify({ g: 'fixture' })));
  await page.getByLabel('Extra prefers only venmo').check();
  await page.getByLabel('Bea prefers only zelle').check();
  await page.getByLabel('Counterpart for Extra').selectOption('c');
  await page.locator('#alias-from').selectOption('x');
  await page.locator('#alias-to').selectOption('a');
  await page.getByRole('button', { name: /^fold/ }).click();
  await expect(page.getByLabel('Alex prefers only venmo')).toBeChecked();
  await expect(page.getByLabel('Counterpart for Alex')).toHaveValue('c');
  await page.getByLabel('Dan prefers only venmo').check();
  await page.getByLabel('Counterpart for Dan').selectOption('c');
  await page.getByLabel('Unfold Extra').click();
  await expect(page.getByLabel('Extra prefers only venmo')).toBeChecked();
  await expect(page.getByLabel('Counterpart for Extra')).toHaveValue('c');
  await expect(page.getByLabel('Alex prefers only venmo')).not.toBeChecked();
  await expect(page.getByLabel('Counterpart for Alex')).toHaveValue('');
  await page.locator('#alias-from').selectOption('x');
  await page.locator('#alias-to').selectOption('a');
  await page.getByRole('button', { name: /^fold/ }).click();
  await page.getByLabel('Counterpart for Alex').selectOption('b');
  await page.getByLabel('Counterpart for Alex').selectOption('');
  const payments = page.getByRole('region', { name: /^payments/ }).getByRole('listitem');
  await expect(payments).toHaveCount(2);
  await expect(payments.filter({ hasText: /isolated/ })).toHaveCount(0);
});
