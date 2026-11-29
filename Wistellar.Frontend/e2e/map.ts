import { expect, type Page } from "@playwright/test";
import { positionOf, user } from "./stub-api";

export const menuButton = (page: Page) => page.locator(".app-menu > button");
export const dialog = (page: Page) => page.locator("dialog");
export const panel = (page: Page) => page.getByRole("region", { name: "Network details" });
export const canvas = (page: Page) => page.locator(".maplibregl-canvas");
export const filtersButton = (page: Page) => page.getByRole("button", { name: "Filters", exact: true });
export const filtersPane = (page: Page) => page.getByRole("dialog", { name: "Filters" });
/** The query field in the filters pane: the whole filter, as typed. There only while the pane is open. */
export const filterBox = (page: Page) => filtersPane(page).locator("#filter");
/** MapLibre's location button. Its name changes with its state, so this goes by its class. */
export const locateButton = (page: Page) => page.locator(".maplibregl-ctrl-geolocate");
/** The type toggles, in the filters pane. */
export const typeToggles = (page: Page) => filtersPane(page).getByRole("group", { name: "Network types" });

/** Opens the filters pane with the funnel button. */
export async function openFilters(page: Page) {
  await filtersButton(page).click();
  await expect(filtersPane(page)).toBeVisible();
}

/** The filter as the page writes it into the link, without the view. */
export function linkFilter(page: Page) {
  const params = new URL(page.url()).searchParams;
  for (const name of ["z", "lat", "lon"]) params.delete(name);
  return Array.from(params, ([name, value]) => `${name}=${value}`).join("&");
}

/** Types a whole query into the filters pane's query field, opening the pane first. */
export async function enterFilter(page: Page, query: string) {
  if (!(await filtersPane(page).isVisible())) await openFilters(page);
  await filterBox(page).fill(query);
  await filterBox(page).press("Enter");
}

/** Compare view parameters numerically, allowing the app to change their decimal formatting. */
export function mapQuery(page: Page) {
  const params = new URL(page.url()).searchParams;
  params.sort();
  return Array.from(params, ([name, value]) => ({
    name,
    value: ["z", "lat", "lon"].includes(name) ? Number(value) : value,
  }));
}

/** Opens the map centered on a stub network, optionally with a stored session and a filter in the link. */
export async function visitMap(
  page: Page,
  {
    at = "00:00:00:00:00:01",
    zoom = 14,
    token,
    filter,
  }: { at?: string; zoom?: number; token?: string; filter?: string } = {},
) {
  if (token) await page.addInitScript((t) => localStorage.setItem("access_token", t), token);
  const [lon, lat] = positionOf(at);
  await page.goto(`/?z=${zoom}&lat=${lat}&lon=${lon}${filter ? `&${filter}` : ""}`);
  await expect(canvas(page)).toBeVisible();
  await expect.poll(() => linkFilter(page)).not.toBe("");
}

export async function openSignIn(page: Page) {
  await menuButton(page).click();
  await page.getByRole("menuitem", { name: "Sign in" }).click();
  await expect(dialog(page)).toHaveAttribute("open");
}

export async function fillInSignIn(page: Page, password = user.password) {
  await page.locator("#username").fill(user.name);
  await page.locator("#password").fill(password);
}

export async function signIn(page: Page) {
  await openSignIn(page);
  await fillInSignIn(page);
  await page.locator('dialog button[type="submit"]').click();
  await expect(dialog(page)).not.toHaveAttribute("open");
}

export async function canvasCenter(page: Page) {
  const box = (await canvas(page).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/**
 * Waits until the network under the map's center is drawn. The map shows a pointer cursor over a
 * network, so this keeps moving the mouse there until it does.
 */
export async function waitForNetworkAtCenter(page: Page) {
  const { x, y } = await canvasCenter(page);
  await expect(async () => {
    await page.mouse.move(x + 2, y + 2);
    await page.mouse.move(x, y);
    expect(await canvas(page).evaluate((el) => el.style.cursor)).toBe("pointer");
  }).toPass();
}

/** Waits until no network is drawn under the map's center, which shows as no pointer cursor there. */
export async function waitForNoNetworkAtCenter(page: Page) {
  const { x, y } = await canvasCenter(page);
  await expect(async () => {
    await page.mouse.move(x + 2, y + 2);
    await page.mouse.move(x, y);
    expect(await canvas(page).evaluate((el) => el.style.cursor)).toBe("");
  }).toPass();
}

/** Clicks the network at the map's center and waits for its details panel. */
export async function openPanelAtCenter(page: Page) {
  await waitForNetworkAtCenter(page);
  const { x, y } = await canvasCenter(page);
  await page.mouse.click(x, y);
  await expect(panel(page)).toBeVisible();
}

/** The value cell of a details panel row. */
export function detail(page: Page, label: string) {
  return panel(page)
    .locator("dt")
    .filter({ hasText: new RegExp(`^${label}$`) })
    .locator("xpath=following-sibling::dd[1]");
}

/** Zooms out with the map's own control, which makes the map ask for new tiles. */
export async function zoomOut(page: Page) {
  await page.locator(".maplibregl-ctrl-zoom-out").click();
}
