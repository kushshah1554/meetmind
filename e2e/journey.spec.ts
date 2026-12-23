import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

// 10 seconds of speech: "Welcome to the weekly planning meeting. Today we will review the budget..."
const SAMPLE = fileURLToPath(
  new URL('../services/transcriber/tests/data/sample.webm', import.meta.url),
);

test('a person signs up, uploads a recording, asks about it and writes the follow-up', async ({
  page,
}) => {
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Ada Tester');
  await page.getByLabel('Email').fill(`ada-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('heading', { name: 'Meetings' })).toBeVisible();

  await page.getByLabel(/Upload a recording/).setInputFiles(SAMPLE);
  await page.getByRole('link', { name: 'sample' }).click();

  // Every stage, from the audio to the analysis, has run when the last step is ticked.
  await expect(page.getByText('✓ Analyzing')).toBeVisible({ timeout: 180_000 });

  await expect(page.getByText('reviewed the budget and who sends the report')).toBeVisible();
  await page.getByRole('tab', { name: /Action items/ }).click();
  await expect(page.getByText('Send the report')).toBeVisible();

  await page.getByRole('tab', { name: 'Ask' }).click();
  await page.getByLabel('Question about this meeting').fill('What will they review?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  // A claim without a source to play is not an answer.
  await expect(page.getByRole('button', { name: /^Source 1, play from/ })).toBeVisible();

  await page.getByRole('tab', { name: 'Email' }).click();
  await page.getByRole('button', { name: 'Write email' }).click();
  await expect(page.getByLabel('Subject')).toHaveValue('Follow-up: weekly planning meeting');
  // The model wrote the greeting; the action items are added by the server, in full.
  await expect(page.getByLabel('Email text')).toHaveValue(
    /Action items:\n- Unassigned: Send the report/,
  );
});

test('an answer plays from the line it cites, not from the start of its source', async ({
  page,
}) => {
  await page.goto('/signup');
  await page.getByLabel('Name').fill('Lin Tester');
  await page.getByLabel('Email').fill(`lin-${Date.now()}@example.com`);
  await page.getByLabel('Password').fill('correct horse battery');
  await page.getByRole('button', { name: 'Sign up' }).click();
  await page.getByRole('button', { name: 'Try a sample meeting' }).click();
  await page.getByRole('tab', { name: 'Ask' }).click();
  // The sample is indexed in the background, and cannot be asked about before that.
  await expect(async () => {
    await page.getByLabel('Question about this meeting').fill('When do we launch?');
    await page.getByRole('button', { name: 'Ask', exact: true }).click();
    // The fake model cites [1.2], the second line.
    await expect(page.getByRole('button', { name: /^Source 1, play from/ })).toBeVisible({
      timeout: 2_000,
    });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: /^Source 1, play from 0:00$/ })).toBeHidden();
});
