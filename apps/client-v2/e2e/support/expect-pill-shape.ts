import { expect, type Locator } from '@playwright/test';

export async function expectPillShape(control: Locator) {
  await expect(control).toBeVisible();
  const { radii, height } = await control.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      radii: [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ].map(Number.parseFloat),
    };
  });
  expect(Math.min(...radii), control.toString()).toBeGreaterThanOrEqual(height / 2);
}
