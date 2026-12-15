import { expect, type Page } from '@playwright/test';
import { readPageScroll } from './read-page-scroll';

export async function assertPageScrollable(page: Page, position = { x: 8, y: 150 }) {
  await expect.poll(async () => (await readPageScroll(page)).locked).toBe(false);
  const { top } = await readPageScroll(page);
  await page.mouse.move(position.x, position.y);
  await page.mouse.wheel(0, top > 0 ? -120 : 120);
  await expect.poll(async () => (await readPageScroll(page)).top).not.toBe(top);
}
