import { expect, test, type Page } from '@playwright/test';

/** Opens a player's settings from the results, does something there and closes them. */
async function settings(page: Page, player: string, act: (sheet: ReturnType<Page['getByRole']>) => Promise<unknown>) {
  await page.getByRole('region', { name: /^Results/ }).getByRole('button', { name: new RegExp(`^${player}`) }).click();
  const sheet = page.getByRole('dialog', { name: player });
  await act(sheet);
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(sheet).toHaveCount(0);
}

test('the bundled demo ledger produces a payment plan', async ({ page }) => {
  await page.goto('/');
  const [ledger] = await Promise.all([
    page.waitForResponse('**/api/ledger?gameId=demo'),
    page.getByRole('button', { name: 'Open the example' }).click(),
  ]);
  expect(await ledger.headerValue('x-demo-source')).toBe('fixture');

  const payments = page.getByRole('region', { name: /^Payments/ }).getByRole('listitem');
  await expect(payments).toHaveCount(6);
  await expect(payments.filter({ hasText: /Andrew\s*pays\s*Kevin/ })).toContainText('$425');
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
  await expect(page.getByRole('region', { name: /^Payments/ })).toContainText('$3');
  await page.getByRole('button', { name: 'Get the shared link' }).click();
  const submitted = page.waitForRequest('**/api/games');
  await page.getByRole('dialog').getByRole('button', { name: 'Get the link' }).click();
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
  const rule = 'Settles only with';
  const same = 'Same person as';
  await settings(page, 'Extra', async (sheet) => {
    await sheet.getByRole('radio', { name: 'Venmo' }).click();
    await sheet.getByLabel(rule).selectOption('c');
  });
  await settings(page, 'Bea', (sheet) => sheet.getByRole('radio', { name: 'Zelle' }).click());
  await settings(page, 'Extra', (sheet) => sheet.getByLabel(same).selectOption('a'));
  await settings(page, 'Alex', async (sheet) => {
    await expect(sheet.getByRole('radio', { name: 'Venmo' })).toBeChecked();
    await expect(sheet.getByLabel(rule)).toHaveValue('c');
  });
  await settings(page, 'Dan', async (sheet) => {
    await sheet.getByRole('radio', { name: 'Venmo' }).click();
    await sheet.getByLabel(rule).selectOption('c');
  });
  await settings(page, 'Extra', async (sheet) => {
    await sheet.getByLabel(same).selectOption('');
    await expect(sheet.getByRole('radio', { name: 'Venmo' })).toBeChecked();
    await expect(sheet.getByLabel(rule)).toHaveValue('c');
  });
  await settings(page, 'Alex', async (sheet) => {
    await expect(sheet.getByRole('radio', { name: 'Any' })).toBeChecked();
    await expect(sheet.getByLabel(rule)).toHaveValue('');
  });
  await settings(page, 'Extra', (sheet) => sheet.getByLabel(same).selectOption('a'));
  await settings(page, 'Alex', async (sheet) => {
    await sheet.getByLabel(rule).selectOption('b');
    await sheet.getByLabel(rule).selectOption('');
  });
  const payments = page.getByRole('region', { name: /^Payments/ }).getByRole('listitem');
  await expect(payments).toHaveCount(2);
  await expect(payments.filter({ hasText: /Set by a rule/ })).toHaveCount(0);
});

test('an incomplete plan stays pending for the game and only the affected players', async ({ page }) => {
  const game = {
    game: { id: 'fixture1', pokernowGameId: 'fixture', sourceUnit: 'cents', unitProvenance: 'header',
      startedAt: 0, endedAt: 0, createdAt: 0, updatedAt: 1, finalizedAt: null, finalizedBy: null, note: null },
    players: Object.entries({ a: 6000, x: 4000, b: -1000, c: -10_000, d: 1000 })
      .map(([playerId, netCents]) => ({ playerId, nickname: playerId, netCents })),
    aliases: [{ playerId: 'x', aliasToPlayerId: 'a', createdAt: 0, createdBy: null }],
    isolations: [
      { playerId: 'a', counterpartId: 'b', createdAt: 0 },
      { playerId: 'b', counterpartId: 'x', createdAt: 0 },
    ],
    payments: [{ id: 'p1', fromPlayerId: 'c', toPlayerId: 'd', amountCents: 1000, position: 0,
      forced: false, completedAt: 1, completedBy: null }],
    adjustments: [], audit: [], paymentMethods: [],
  };
  await page.route('**/api/games/fixture1', (route) => route.fulfill({ json: { game } }));
  await page.goto('/');
  const panel = page.getByRole('region', { name: /^Payments/ });
  for (const [id, status] of [['c', 'Still open'], ['d', 'You are done']] as const) {
    await page.evaluate((playerId) => {
      localStorage.setItem('spn-identity:fixture1', JSON.stringify({ playerId, nickname: playerId }));
    }, id);
    await page.goto('/g/fixture1');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(status);
    await expect(page.locator('main')).toContainText(`You are ${id}.`);
    await expect(page).toHaveTitle(/^Settlement pending/);
    await expect(page.getByRole('button', { name: 'Lock the payments' })).toBeDisabled();
    await expect(panel).not.toContainText('1 of 1 paid');
  }
});

test('a link that is not from PokerNow says so, and typed payments survive a turned tablet', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('PokerNow link').fill('https://www.pokerstars.com/table/123');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('That is not a PokerNow game link');

  await page.getByRole('button', { name: 'Open the example' }).click();
  await page.getByRole('region', { name: 'Already paid' }).getByRole('button', { name: 'Add' }).click();
  await page.getByLabel('Amount').fill('200');
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(page.getByLabel('Amount')).toHaveValue('200');
});

test('a double press opens the sheet once and leaves it open', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Open the example' }).click();
  await page.getByRole('button', { name: 'Get the shared link' }).dblclick();
  const sheet = page.getByRole('dialog', { name: 'Get the shared link' });
  await expect(sheet).toHaveAttribute('data-open', 'true');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('clearing a live amount error keeps both presses on the shortcut', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 870 });
  const game = { id: 'table123', status: 'active', version: 1, hostPlayerId: 'a',
    totalChipBankCents: null, createdAt: 1, updatedAt: 1 };
  const player = { playerId: 'a', name: 'Alex', status: 'active', isHost: true, sortOrder: 0 };
  const entries = [1, 500, 1000, 20125, 123456].map((amountCents, i) => ({
    id: `buy${i}`, playerId: 'a', entryType: 'buy_in', amountCents, voidedAt: null, createdAt: i,
  }));
  const snapshot = {
    game, players: [player], entries, chipCheckpoints: [], audit: [],
    bankSummary: { totalChipBankCents: null, expectedBankOnHandCents: null, chipsInPlayCents: 145082 },
    playerSummaries: [{ ...player, buyInCents: 145082, cashOutCents: 0, netCents: -145082,
      priorPaymentCents: 0, priorReceivedCents: 0, hasFinalCashout: false }],
  };
  await page.route('**/api/live-games/table123', (route) => route.fulfill({ json: { game: snapshot } }));
  await page.route('**/api/live-games/table123/entries', (route) => route.fulfill({ json: { game: snapshot } }));
  await page.goto('/live/table123');
  for (const [action, shortcut, value] of [
    ['Buy in Alex', '$1,234.56', '1,234.56'],
    ['Cash out Alex', 'Busted · $0', '0'],
  ] as const) {
    await page.getByRole('button', { name: action }).click();
    const amount = page.getByRole('textbox', { name: /^Alex/ });
    await amount.fill('1.2.3');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(amount).toHaveAccessibleDescription(/Enter an amount/);
    const chip = page.getByRole('button', { name: shortcut, exact: true });
    await chip.scrollIntoViewIfNeeded();
    const before = await chip.boundingBox();
    await chip.dblclick();
    await expect(amount).toHaveValue(value);
    await expect(amount).toHaveAttribute('aria-invalid', 'false');
    expect(await chip.boundingBox()).toEqual(before);
    if (value === '0') await expect(page.getByLabel('Alex stops playing')).toBeChecked();
  }
});
