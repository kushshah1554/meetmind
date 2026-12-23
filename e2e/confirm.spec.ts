import { expect, test, type Page } from '@playwright/test';

async function signUp(page: Page, name: string) {
  await page.goto('/signup');
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Email').fill(`${name.split(' ')[0]}-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('heading', { name: 'Meetings' })).toBeVisible();
}

test('nothing is deleted or removed until it is confirmed', async ({ page, browser }) => {
  const dialog = page.getByRole('alertdialog');
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  await signUp(page, 'Olga Owner');

  await page.getByRole('button', { name: 'Try a sample meeting' }).click();
  const regenerate = page.getByRole('button', { name: 'Regenerate' });
  await expect(regenerate).toHaveCount(3);
  let started = 0;
  page.on('request', (request) => {
    if (request.url().endsWith('/regenerate')) started++;
  });
  await regenerate.first().click();
  await cancel.click();
  await expect(dialog).toBeHidden();
  expect(started).toBe(0);
  await regenerate.first().click();
  const accepted = page.waitForResponse(/\/regenerate$/);
  await dialog.getByRole('button', { name: 'Regenerate' }).click();
  expect((await accepted).status()).toBe(202);
  await expect(regenerate).toHaveCount(3, { timeout: 30_000 });

  await page.getByRole('tab', { name: /Action items/ }).click();
  const items = page.getByRole('tabpanel').getByRole('listitem');
  await expect(items.first()).toBeVisible();
  const count = await items.count();
  const deleteItem = items.first().getByRole('button', { name: 'Delete' });
  await deleteItem.click();
  await cancel.click();
  await expect(items).toHaveCount(count);
  await deleteItem.click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(items).toHaveCount(count - 1);

  const deleteMeeting = page.getByRole('button', { name: 'Delete meeting' });
  await deleteMeeting.click();
  // Enter pressed without reading must not delete, so the safe button has the focus.
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(deleteMeeting).toBeFocused();
  await deleteMeeting.click();
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No meetings yet')).toBeVisible();

  await page.getByRole('link', { name: 'Settings' }).click();
  const days = page.getByLabel('Delete recordings after');
  await days.selectOption('30');
  await cancel.click();
  await expect(days).toHaveValue('');
  await days.selectOption('30');
  await dialog.getByRole('button', { name: 'Delete recordings' }).click();
  await expect(days).toHaveValue('30');
  await page.reload();
  await expect(days).toHaveValue('30');

  await page.getByRole('button', { name: 'Make invite link' }).click();
  const link = await page.getByLabel('Invite link').inputValue();
  const guest = await (await browser.newContext()).newPage();
  await signUp(guest, 'Mia Member');
  await guest.goto(link);
  await guest.getByRole('button', { name: 'Join' }).click();
  await expect(guest.getByRole('heading', { name: 'Meetings' })).toBeVisible();

  await page.reload();
  const member = page.getByRole('listitem').filter({ hasText: 'Mia Member' });
  await member.getByRole('button', { name: 'Remove' }).click();
  await expect(dialog).toContainText('Remove Mia Member?');
  await cancel.click();
  await expect(member).toBeVisible();
  await member.getByRole('button', { name: 'Remove' }).click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  await expect(member).toBeHidden();
});
