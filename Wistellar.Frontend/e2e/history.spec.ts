import type { Page } from "@playwright/test";
import { test, expect, stubToken, type StubApi } from "./stub-api";
import {
  canvasCenter,
  enterFilter,
  filterBox,
  filtersButton,
  filtersPane,
  linkFilter,
  openFilters,
  visitMap,
  waitForNetworkAtCenter,
  waitForNoNetworkAtCenter,
  zoomOut,
} from "./map";

const defaultFilter = "type=W|B|E|G|C|D|L|N&ssid=_%&time[gt]=1d";

/** The view as the app writes it into the URL. */
function linkView(page: Page) {
  const params = new URL(page.url()).searchParams;
  return { z: params.get("z"), lat: params.get("lat"), lon: params.get("lon") };
}

/** The filter the page holds, as the query field shows it, for when the link has it already. */
async function shownFilter(page: Page) {
  await openFilters(page);
  const query = await filterBox(page).inputValue();
  await closeFilters(page);
  return query;
}

async function closeFilters(page: Page) {
  await filtersButton(page).click();
  await expect(filtersPane(page)).toHaveCount(0);
}

/** Drags the map with the mouse from its center. */
async function dragMap(page: Page, dx: number, dy: number) {
  const { x, y } = await canvasCenter(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 10 });
  await page.mouse.up();
}

test.describe("history", () => {
  test.beforeEach(async ({ page }) => {
    await visitMap(page, { token: stubToken() });
    await expect.poll(() => linkFilter(page)).toBe(defaultFilter);
  });

  test("goes back and forward through filter and view changes", async ({ page }) => {
    const start = linkView(page);
    await waitForNetworkAtCenter(page);

    await enterFilter(page, "type=W");
    await closeFilters(page);
    await expect.poll(() => linkFilter(page)).toBe("type=W");

    await dragMap(page, 200, 150);
    await expect.poll(() => linkView(page)).not.toEqual(start);
    const dragged = linkView(page);
    await waitForNoNetworkAtCenter(page);

    // The map goes back to where it was, under the same filter.
    await page.goBack();
    await expect.poll(() => linkView(page)).toEqual(start);
    await waitForNetworkAtCenter(page);
    expect(linkFilter(page)).toBe("type=W");

    // Then to the filter before.
    await page.goBack();
    await expect.poll(() => linkFilter(page)).toBe(defaultFilter);
    expect(await shownFilter(page)).toBe(defaultFilter);
    expect(linkView(page)).toEqual(start);

    // Going back added no entries of its own, so forward retraces both steps.
    await page.goForward();
    await expect.poll(() => linkFilter(page)).toBe("type=W");
    expect(await shownFilter(page)).toBe("type=W");

    await page.goForward();
    await expect.poll(() => linkView(page)).toEqual(dragged);
    await waitForNoNetworkAtCenter(page);
    expect(linkFilter(page)).toBe("type=W");
  });

  test("goes back to the zoom before", async ({ page }) => {
    // Counted each time the map comes to rest. The Bluetooth and LTE stubs come into view at 13.
    await enterFilter(page, "type=W|B|L");
    await closeFilters(page);
    const types = page.getByRole("button", { name: /^Network types:/ });
    await expect(types).toHaveAttribute("title", /\nIn view: /);
    const countedAt14 = (await types.getAttribute("title"))!;

    await zoomOut(page);
    await expect.poll(() => linkView(page).z).toBe("13.0");
    await expect(types).not.toHaveAttribute("title", countedAt14);

    await page.goBack();
    await expect.poll(() => linkView(page).z).toBe("14.0");
    await expect(types, "at rest at 14 again").toHaveAttribute("title", countedAt14);

    // From 14 again, not from 13, where the map would have stayed.
    await zoomOut(page);
    await expect.poll(() => linkView(page).z).toBe("13.0");
  });

  // A drag sideways keeps the latitude, so `lat` tells whether the second drag is in the link.
  test("gives a view the map moved on from at once no entry of its own", async ({ page }) => {
    const start = linkView(page);
    await dragMap(page, 200, 0);
    await dragMap(page, 0, 150);
    await expect.poll(() => linkView(page).lat).not.toBe(start.lat);
    const end = linkView(page);
    expect(end.lon).not.toBe(start.lon);

    await page.goBack();
    await expect.poll(() => linkView(page)).toEqual(start);

    await page.goForward();
    await expect.poll(() => linkView(page)).toEqual(end);
  });

  test("keeps the entry of a view the map stayed at", async ({ page }) => {
    const start = linkView(page);
    await dragMap(page, 200, 0);
    await expect.poll(() => linkView(page).lon).not.toBe(start.lon);
    const stayed = linkView(page);
    expect(stayed.lat).toBe(start.lat);

    // The page's stay time is 2s.
    await page.waitForTimeout(2500);
    await dragMap(page, 0, 150);
    await expect.poll(() => linkView(page).lat).not.toBe(start.lat);

    await page.goBack();
    await expect.poll(() => linkView(page)).toEqual(stayed);
    await page.goBack();
    await expect.poll(() => linkView(page)).toEqual(start);
  });

  // A flight zooms out a little on its way, even for a pan, so the map asks for tiles a level
  // up; a jump between two views at 14 never does.
  test("flies back to the view before", async ({ page, api }) => {
    const start = linkView(page);
    await dragMap(page, 400, 0);
    await expect.poll(() => linkView(page)).not.toEqual(start);
    const asked = api.tiles.length;

    await page.goBack();
    await expect.poll(() => linkView(page)).toEqual(start);
    await expect.poll(() => tileZooms(api, asked)).toContain(13);
    await waitForNetworkAtCenter(page);
  });

  test("jumps back to the view before where motion is reduced", async ({ page, api }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const start = linkView(page);
    await dragMap(page, 400, 0);
    await expect.poll(() => linkView(page)).not.toEqual(start);
    const asked = api.tiles.length;

    await page.goBack();
    await expect.poll(() => linkView(page)).toEqual(start);
    await waitForNetworkAtCenter(page);
    expect(tileZooms(api, asked)).not.toContain(13);
  });
});

/** The zoom levels of the network tiles the map asked for since the first `since`. */
function tileZooms(api: StubApi, since: number) {
  return api.tiles.slice(since).map((tile) => Number(new URL(tile.url()).pathname.split("/")[3]));
}
