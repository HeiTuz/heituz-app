import { test, expect } from '@playwright/test';
import { useStudioNodeHarness, EMPTY_SESSION, serveNodeScreen, sidebarTab, sidebarPanel } from './_studioNodeHarness';

useStudioNodeHarness();

test('the fal group adds the one fixed model node with its own controls', async ({ page }) => {
  const submits = await serveNodeScreen(page, [EMPTY_SESSION]);
  await page.goto('/#node');
  await sidebarTab(page, '노드').click();
  const panel = sidebarPanel(page);
  await expect(panel.getByRole('heading', { name: '내 계정', exact: true })).toBeVisible();
  await expect(panel.getByRole('heading', { name: '크레딧 사용', exact: true })).toBeVisible();
  const models = ['Seedream 5.5'];
  for (const [index, name] of models.entries()) {
    await panel.getByRole('searchbox').fill(name);
    await panel.getByRole('button', { name: `${name} 크레딧`, exact: true }).click();
    await expect(page.locator('.image-node')).toHaveCount(index + 1);
    const node = page.locator('.image-node').last();
    await expect(node.getByTestId('fal-fixed-model')).toContainText(name);
    await expect(node.getByRole('combobox', { name: '모델', exact: true })).toHaveCount(0);
    await expect(node.getByRole('combobox', { name: '품질', exact: true })).toHaveCount(0);
    await expect(node.getByRole('combobox', { name: '해상도', exact: true }).locator('option')).toHaveText(['1K', '1.5K', '2K']);
    await expect(node.getByRole('combobox', { name: '형식', exact: true }).locator('option')).toHaveText(['PNG']);
  }
  expect(submits).toEqual([]);
});

test('the subscription Grok node hides quality and the fal menu fits desktop and phone widths', async ({ page }) => {
  // Two subscription nodes side by side: the ChatGPT one shows quality, so a zero count for the Grok one is not read
  // before the canvas is drawn (a palette node takes the app's lane, ChatGPT in this fixture, and never shows the rule).
  const lane = (id: string, x: number, provider: string, model: string) => ({ id, x, y: 0, data: { prompt: '', provider, model, status: 'empty' } });
  const submits = await serveNodeScreen(page, [{ ...EMPTY_SESSION, nodes: [lane('gpt', 0, 'oauth', 'gpt-6.1-sol'), lane('grok', 420, 'grok', 'grok-imagine-image-2.0')] }]);
  await page.goto('/#node');
  const quality = (id: string) => page.locator(`.react-flow__node[data-id="${id}"]`).getByRole('combobox', { name: '품질', exact: true });
  await expect(quality('gpt')).toHaveCount(1);
  await expect(page.locator('.react-flow__node[data-id="grok"]')).toContainText('Grok');
  await expect(quality('grok')).toHaveCount(0);
  await sidebarTab(page, '노드').click();
  for (const viewport of [{ width: 1280, height: 800 }, { width: 960, height: 600 }, { width: 375, height: 812 }]) {
    await page.setViewportSize(viewport);
    if (!await sidebarPanel(page).isVisible()) await sidebarTab(page, '노드').click();
    await expect(sidebarPanel(page).getByRole('heading', { name: '크레딧 사용', exact: true })).toBeVisible();
    const overflow = await sidebarPanel(page).evaluate(element => element.scrollWidth > element.clientWidth + 1);
    expect(overflow).toBe(false);
  }
  expect(submits).toEqual([]);
});
