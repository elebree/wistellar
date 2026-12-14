import type { Locator, Page } from "@playwright/test";
import { test, expect, positionOf, stubToken, type StubApi } from "./stub-api";
import { canvas, enterFilter, filterBox, filtersButton, linkFilter, locateButton, openFilters, visitMap } from "./map";

// The time range bar under the map reads and writes the filter's `time[gt]` and `time[lt]`.

const timeline = (page: Page) => page.getByRole("group", { name: "Timeline" });
/** The pin at the start of the toolbar, while the timeline is open: pressed, it stays open. */
const pin = (page: Page) => page.locator(".time-filter").getByRole("button", { name: "Timeline", exact: true });
/** The range text, which opens and closes the timeline. */
const rangeText = (page: Page, expanded: boolean) => page.locator(".time-filter").getByRole("button", { expanded });
/** A click on the map, away from the bars at its top and bottom. */
async function clickMap(page: Page) {
  const map = (await canvas(page).boundingBox())!;
  await page.mouse.click(map.x + map.width / 2, map.y + 100);
}
/** MapLibre's attribution toggle: a `<summary>`, so not a button by role. */
const attribution = (page: Page) => page.locator(".maplibregl-ctrl-attrib-button");

/** The map's buttons down the right edge that always show, top to bottom. */
const buttons = (page: Page) => [filtersButton(page), page.locator(".maplibregl-ctrl-zoom-in"), locateButton(page)];
const boxesOf = (locators: Locator[]) => Promise.all(locators.map((locator) => locator.boundingBox()));

/** Whether a tap at the element's center would hit it, i.e. nothing covers it. */
const isOnTop = (locator: Locator) =>
  locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return hit !== null && el.contains(hit);
  });
const startHandle = (page: Page) => page.getByRole("slider", { name: "Start", exact: true });
const endHandle = (page: Page) => page.getByRole("slider", { name: "End", exact: true });

const april = { from: "2026-04-01T00:00:00Z", to: "2026-05-01T00:00:00Z" };

/** Opens the map with a filter in the link, signed in. */
async function visitWithFilter(page: Page, filter: string) {
  await page.addInitScript((t) => localStorage.setItem("access_token", t), stubToken());
  const [lon, lat] = positionOf("00:00:00:00:00:01");
  await page.goto(`/?z=14&lat=${lat}&lon=${lon}&${filter}`);
  await expect(canvas(page)).toBeVisible();
}

const urlParam = (page: Page, name: string) => new URL(page.url()).searchParams.get(name);
const lastTileParam = (api: StubApi, name: string) => {
  const tile = api.tiles.at(-1);
  return tile ? new URL(tile.url()).searchParams.get(name) : undefined;
};

test.use({ timezoneId: "UTC", locale: "en-US" });

test.describe("time range", () => {
  test("shows the range in the link's filter", async ({ page }) => {
    await visitWithFilter(page, `type=W&time[gt]=${april.from}&time[lt]=${april.to}`);

    await expect(startHandle(page)).toHaveAttribute("aria-valuenow", String(Date.parse(april.from)));
    await expect(endHandle(page)).toHaveAttribute("aria-valuenow", String(Date.parse(april.to)));
  });

  test("follows a range typed into the query field", async ({ page }) => {
    await visitMap(page, { token: stubToken() });

    await enterFilter(page, `type=W&time[gt]=${april.from}&time[lt]=${april.to}`);

    await expect(startHandle(page)).toHaveAttribute("aria-valuenow", String(Date.parse(april.from)));
    await expect(endHandle(page)).toHaveAttribute("aria-valuenow", String(Date.parse(april.to)));
  });

  test("writes a moved range into the filter, the link and the tiles", async ({ page, api }) => {
    await visitWithFilter(page, `type=W&time[gt]=${april.from}&time[lt]=${april.to}`);
    await expect(startHandle(page)).toHaveAttribute("aria-valuenow", String(Date.parse(april.from)));

    await startHandle(page).press("ArrowRight");

    // The link changes once its navigation is done, and the old one would match the pattern too.
    await expect.poll(() => linkFilter(page)).not.toContain(`time[gt]=${april.from}`);
    expect(linkFilter(page)).toMatch(/^type=W&time\[gt\]=2026-04-\d\dT\d\d:\d\d:\d\dZ&time\[lt\]=2026-05-01T00:00:00Z$/);
    const from = linkFilter(page).match(/time\[gt\]=([^&]+)/)![1];
    expect(Date.parse(from)).toBeGreaterThan(Date.parse(april.from));
    await expect.poll(() => urlParam(page, "time[gt]")).toBe(from);
    await expect.poll(() => urlParam(page, "time[lt]")).toBe(april.to);
    await expect.poll(() => lastTileParam(api, "time[gt]")).toBe(from);
  });

  test("keeps a range that ends now relative, so it still ends now on the next start", async ({ page, api }) => {
    // The default filter is the last day; the period buttons then pick other "last …" windows.
    await visitMap(page, { token: stubToken() });
    await openFilters(page);
    await expect(filterBox(page)).toHaveValue(/&time\[gt\]=1d$/);

    await page.getByRole("button", { name: "Month", exact: true }).click();

    await expect.poll(() => linkFilter(page)).toBe("type=W|B|E|G|C|D|L|N&ssid=_%&time[gt]=30d");
    await expect.poll(() => urlParam(page, "time[gt]")).toBe("30d");
    await expect.poll(() => lastTileParam(api, "time[gt]")).toBe("30d");

    // A fixed range before it leaves no `time[lt]` behind in the link.
    await enterFilter(page, `type=W&time[gt]=${april.from}&time[lt]=${april.to}`);
    await expect.poll(() => urlParam(page, "time[lt]")).toBe(april.to);
    await enterFilter(page, "type=W&time[gt]=1d");
    await expect.poll(() => urlParam(page, "time[gt]")).toBe("1d");
    expect(urlParam(page, "time[lt]")).toBeNull();

    await page.goto("/");
    await openFilters(page);
    await expect(filterBox(page)).toHaveValue("type=W&time[gt]=1d");
  });

  test("isn't there while signed out", async ({ page }) => {
    await visitMap(page);
    await expect(page.locator(".time-filter")).toHaveCount(0);
  });

  test("lies over the bottom of the map, blurred, with the map's controls above it", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect(timeline(page)).toBeVisible();

    const map = (await canvas(page).boundingBox())!;
    const bar = (await page.locator(".time-filter").boundingBox())!;
    expect(map.height, "map fills the window").toBe(800);
    expect(bar.y + bar.height, "bar at the bottom of the window").toBeCloseTo(800, 0);
    await expect(page.locator(".time-filter")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(page.locator(".time-filter .trs")).toHaveCSS("backdrop-filter", "saturate(1.8) blur(20px)");

    for (const box of await boxesOf(buttons(page))) {
      expect(box!.y + box!.height, "button above the bar").toBeLessThanOrEqual(bar.y);
    }
    await page.locator(".maplibregl-ctrl-bottom-right").getByRole("button", { name: "Zoom in" }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("z")).toBe("15.0");
  });

  // The slider colours its ticks and the "now" line with light-dark(). The build compiles that, for
  // browsers without it, into two variables that only a `color-scheme` declaration sets; without
  // one, both colours apply at once, which is no colour at all, and only the dev server drew them.
  test("draws its ticks and the current time", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect(timeline(page)).toBeVisible();

    await expect(page.locator(".time-filter .trs-axis-major").first()).toHaveCSS("stroke", /^rgb\(/);
    await expect(page.locator(".time-filter .trs-now")).toHaveCSS("background-color", /^rgb\(/);
  });

  test("leaves the map's buttons where they are when the timeline closes, and covers only the attribution", async ({
    page,
  }) => {
    await visitMap(page, { token: stubToken() });
    await expect(timeline(page), "open by default").toBeVisible();
    const open = await boxesOf(buttons(page));
    expect(await isOnTop(attribution(page)), "under the open timeline").toBe(false);

    await rangeText(page, true).click();
    await expect(timeline(page)).toBeHidden();
    expect(await boxesOf(buttons(page)), "buttons in place").toEqual(open);
    expect(await isOnTop(attribution(page)), "shown above the closed bar").toBe(true);
    const bar = (await page.locator(".time-filter").boundingBox())!;
    const attributionBox = (await attribution(page).boundingBox())!;
    expect(attributionBox.y + attributionBox.height).toBeLessThanOrEqual(bar.y);

    // Starting with the timeline closed, the buttons are where an open one leaves them room.
    await page.reload();
    await expect(page.locator(".time-filter")).toBeVisible();
    await expect(timeline(page)).toBeHidden();
    await expect.poll(() => boxesOf(buttons(page)), "buttons in place after a restart").toEqual(open);
  });

  test("closes its timeline on demand only, and starts as it was left", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect(timeline(page), "open by default").toBeVisible();
    await expect(pin(page), "pinned by default").toHaveAttribute("aria-pressed", "true");

    // Working on the map leaves it open.
    await clickMap(page);
    await expect(timeline(page)).toBeVisible();

    await rangeText(page, true).click();
    await expect(timeline(page)).toBeHidden();
    await page.reload();
    await expect(page.locator(".time-filter")).toBeVisible();
    await expect(timeline(page), "still closed after a restart").toBeHidden();

    await rangeText(page, false).click();
    await expect(timeline(page)).toBeVisible();
    await page.reload();
    await expect(timeline(page), "open again after a restart").toBeVisible();
  });

  test("closes its timeline on a click on the map once unpinned, and stays unpinned", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect(timeline(page), "open by default").toBeVisible();

    await pin(page).click();
    await expect(pin(page)).toHaveAttribute("aria-pressed", "false");
    await expect(timeline(page), "open until a click elsewhere").toBeVisible();
    await clickMap(page);
    await expect(timeline(page)).toBeHidden();

    await page.reload();
    await expect(page.locator(".time-filter")).toBeVisible();
    await expect(timeline(page), "still closed after a restart").toBeHidden();
    await rangeText(page, false).click();
    await expect(pin(page), "still unpinned after a restart").toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("time range on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("shows only its toolbar until the timeline is opened", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect(page.locator(".time-filter")).toBeVisible();
    await expect(timeline(page)).toBeHidden();

    // A sheet across the whole width at the bottom edge, with only a top border.
    const card = page.locator(".time-filter .trs");
    const sheet = (await card.boundingBox())!;
    expect(sheet.x, "sheet starts at the left edge").toBe(0);
    expect(sheet.width, "sheet spans the window").toBe(390);
    expect(sheet.y + sheet.height, "sheet at the bottom edge").toBeCloseTo(844, 0);
    await expect(card).toHaveCSS("border-width", "1px 0px 0px");
    await expect(card).toHaveCSS("border-radius", "12px 12px 0px 0px");

    const closed = await boxesOf(buttons(page));
    await rangeText(page, false).click();

    await expect(timeline(page)).toBeVisible();

    // The bar grew upwards, under the map's buttons, which stayed where they were.
    const bar = (await page.locator(".time-filter").boundingBox())!;
    expect(await boxesOf(buttons(page)), "buttons in place").toEqual(closed);
    for (const box of closed) {
      expect(box!.y + box!.height, "button above the opened bar").toBeLessThanOrEqual(bar.y);
    }
  });

  test("closes its timeline on a tap on the map, unless pinned", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await rangeText(page, false).click();
    await expect(timeline(page)).toBeVisible();
    await expect(pin(page), "unpinned by default").toHaveAttribute("aria-pressed", "false");

    await clickMap(page);
    await expect(timeline(page)).toBeHidden();

    await rangeText(page, false).click();
    await pin(page).click();
    await clickMap(page);
    await expect(timeline(page), "pinned, it stays open").toBeVisible();
  });

  test("leaves the map's buttons in place while the timeline is pulled open", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect(page.locator(".time-filter")).toBeVisible();
    await expect(timeline(page)).toBeHidden();
    const closed = await boxesOf(buttons(page));

    // A finger on the bar pulls it up, first part of the way.
    const toolbar = page.locator(".time-filter .trs-toolbar");
    const box = (await toolbar.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const finger = (type: string, clientY: number) =>
      toolbar.dispatchEvent(type, { pointerId: 7, pointerType: "touch", isPrimary: true, clientX: x, clientY });
    await finger("pointerdown", y);
    await finger("pointermove", y - 20);
    await finger("pointermove", y - 50);
    await expect(page.locator(".time-filter .trs-ruler")).toHaveAttribute("data-pulled", "pulling");
    await expect.poll(() => boxesOf(buttons(page)), "buttons in place, half pulled").toEqual(closed);

    // Past halfway, it opens when let go.
    await finger("pointermove", y - 100);
    await finger("pointerup", y - 100);
    await expect(timeline(page)).toBeVisible();
    await expect(page.locator(".time-filter .trs-ruler")).not.toHaveAttribute("data-pulled", "pulling");
    expect(await boxesOf(buttons(page)), "buttons in place, open").toEqual(closed);
  });

  test("shows the presets over the map in frosted glass", async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await page.locator(".time-filter .trs-period-picker").click();

    const presets = page.getByRole("dialog", { name: "Period" });
    await expect(presets).toBeVisible();
    await expect(presets).toHaveCSS("backdrop-filter", "saturate(1.8) blur(20px)");
    await expect(presets).toHaveCSS("background-color", "rgba(255, 255, 255, 0.72)");
  });
});
