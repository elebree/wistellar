import { inflateSync } from "node:zlib";
import type { Locator, Page } from "@playwright/test";
import { test, expect, observationsOf, positionOf, stubToken } from "./stub-api";
import { canvas, canvasCenter, panel, visitMap, waitForNetworkAtCenter } from "./map";

const token = stubToken();

/** The mark on the network last tapped. It goes a moment after its details close. */
const tapMarker = (page: Page) => page.locator(".tap-marker");
const markedDot = (page: Page) => tapMarker(page).locator(".dot");
const shownMac = (page: Page) => panel(page).getByRole("button", { name: /^Copy MAC or cell ID: / });

/** Where position `to` is drawn, in CSS pixels from where `from` is, at `zoom` (512px tiles). */
function offsetBetween(from: [number, number], to: [number, number], zoom: number) {
  const world = 512 * 2 ** zoom;
  const pixel = ([lng, lat]: [number, number]) => ({
    x: ((lng + 180) / 360) * world,
    y: ((1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2) * world,
  });
  const [a, b] = [pixel(from), pixel(to)];
  return { x: b.x - a.x, y: b.y - a.y };
}

/** The color shown at a point of the page, as [r, g, b], from a one-pixel screenshot. */
async function colorAt(page: Page, { x, y }: { x: number; y: number }) {
  const png = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  const [bitDepth, colorType] = [png[24], png[25]];
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) throw new Error("Not an 8-bit RGB(A) PNG");
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) {
    if (png.toString("ascii", at + 4, at + 8) === "IDAT") data.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  }
  // One row of one pixel after its filter byte: every filter leaves the first pixel of the first row as it is.
  return [...inflateSync(Buffer.concat(data)).subarray(1, 4)];
}

/** Keeps the network details from arriving until the returned function is called. */
async function holdNetworkInfo(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === "/geo/network",
    async (route) => {
      await held;
      await route.fallback();
    },
  );
  return release;
}

/** The mark's running animations: what they animate, and whether they loop. */
function animationsOf(marker: Locator) {
  return marker.evaluate((el) =>
    el.getAnimations({ subtree: true }).map((animation) => ({
      name: (animation as CSSAnimation).animationName ?? (animation as CSSTransition).transitionProperty,
      looping: animation.effect?.getTiming().iterations === Infinity,
      properties: [
        ...new Set(
          (animation.effect as KeyframeEffect)
            .getKeyframes()
            .flatMap((frame) =>
              Object.keys(frame).filter((key) => !["offset", "computedOffset", "easing", "composite"].includes(key)),
            ),
        ),
      ],
    })),
  );
}

test.describe("picking a network with a mouse", () => {
  test("picks a network with a click a few pixels beside its dot, and shows a pointer there", async ({ page }) => {
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    const { x, y } = await canvasCenter(page);
    await page.mouse.move(x + 7, y);
    await expect.poll(() => canvas(page).evaluate((el) => el.style.cursor)).toBe("pointer");
    await page.mouse.click(x + 7, y);
    await expect(shownMac(page)).toHaveText("00:00:00:00:00:01");

    // A mouse is precise: a fingertip's reach is out of a click's.
    await page.mouse.move(x + 18, y);
    await expect.poll(() => canvas(page).evaluate((el) => el.style.cursor)).toBe("");
    await page.mouse.click(x + 18, y);
    await expect(panel(page)).toHaveCount(0);
  });
});

test.describe("picking a network on a touch screen", () => {
  test.use({ hasTouch: true });

  test("picks a network with a tap within a fingertip of its dot", async ({ page }) => {
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    const { x, y } = await canvasCenter(page);
    await page.touchscreen.tap(x + 16, y + 14);
    await expect(shownMac(page)).toHaveText("00:00:00:00:00:01");

    // More than 30px from the first tap: a second tap that close would be a double tap, which zooms.
    await page.touchscreen.tap(x - 50, y);
    await expect(panel(page)).toHaveCount(0);
  });

  // One tap per test: two taps this close together would be a double tap, which zooms.
  for (const { share, picked } of [
    { share: 0.6, picked: "00:00:00:00:00:04" },
    { share: 0.4, picked: "00:00:00:00:00:01" },
  ]) {
    test(`picks the nearer of two networks within reach: ${picked}`, async ({ page }) => {
      // At zoom 10, the two networks are drawn about 38px apart.
      const zoom = 10;
      await visitMap(page, { token, zoom });
      await waitForNetworkAtCenter(page);
      const { x, y } = await canvasCenter(page);
      const other = offsetBetween(positionOf("00:00:00:00:00:01"), positionOf("00:00:00:00:00:04"), zoom);
      const [toOther, toCenter] = [1 - share, share].map((part) => part * Math.hypot(other.x, other.y));
      expect(Math.max(toOther, toCenter), "both within a fingertip of the tap").toBeLessThan(24);

      await page.touchscreen.tap(x + other.x * share, y + other.y * share);
      await expect(shownMac(page)).toHaveText(picked);
    });
  }
});

test.describe("picking where a dot on top covers a nearer network below", () => {
  // The cell's dot is drawn on top of the bluetooth network's, whose position is under its edge.
  const cell = "00101_1_1";
  const bluetooth = "00:00:00:00:00:05";
  const zoom = 14;

  /**
   * The point `along` pixels from the cell toward the bluetooth network, on the map centered on the
   * cell, and how far that is from each of them.
   */
  async function towardBluetooth(page: Page, along: number) {
    const { x, y } = await canvasCenter(page);
    const offset = offsetBetween(positionOf(cell), positionOf(bluetooth), zoom);
    const apart = Math.hypot(offset.x, offset.y);
    return {
      x: x + (offset.x / apart) * along,
      y: y + (offset.y / apart) * along,
      toCell: along,
      toBluetooth: Math.abs(apart - along),
    };
  }

  test("a click on the dot on top picks it", async ({ page }) => {
    await visitMap(page, { token, at: cell, zoom });
    await waitForNetworkAtCenter(page);
    const point = await towardBluetooth(page, 2);
    expect(point.toBluetooth, "nearer to the bluetooth network").toBeLessThan(point.toCell);
    await page.mouse.click(point.x, point.y);
    await expect(shownMac(page)).toHaveText(cell);
  });

  test("a click where the dot below shows picks that one", async ({ page }) => {
    await visitMap(page, { token, at: cell, zoom });
    await waitForNetworkAtCenter(page);
    // Off the cell's dot, 4px in radius, and on the bluetooth network's.
    const point = await towardBluetooth(page, 6);
    expect(point.toBluetooth).toBeLessThan(4);
    await page.mouse.click(point.x, point.y);
    await expect(shownMac(page)).toHaveText(bluetooth);
  });

  test.describe("on a touch screen", () => {
    test.use({ hasTouch: true });

    test("a tap on the dot on top picks it", async ({ page }) => {
      await visitMap(page, { token, at: cell, zoom });
      await waitForNetworkAtCenter(page);
      const point = await towardBluetooth(page, 2);
      await page.touchscreen.tap(point.x, point.y);
      await expect(shownMac(page)).toHaveText(cell);
    });
  });
});

test.describe("the mark on the tapped network", () => {
  test("shows on the network at once, in its layer's color, and pulses until the details arrive", async ({
    page,
  }) => {
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    const release = await holdNetworkInfo(page);
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x + 5, y);

    await expect(tapMarker(page)).toHaveAttribute("data-state", "loading");
    await expect(panel(page)).toHaveCount(0);
    await expect(tapMarker(page)).toHaveCSS("pointer-events", "none");
    await expect(markedDot(page)).toHaveCSS("background-color", "rgb(255, 99, 71)"); // tomato, as WiFi
    // On the network's dot, not where the click was.
    await expect
      .poll(async () => {
        const box = (await markedDot(page).boundingBox())!;
        return [box.x + box.width / 2 - x, box.y + box.height / 2 - y].map((d) => Math.round(Math.abs(d)));
      })
      .toEqual([0, 0]);

    // Rings keep leaving it, through animations the browser runs off the main thread.
    await expect.poll(async () => (await animationsOf(tapMarker(page))).filter((a) => a.looping).length).toBe(2);
    const animations = await animationsOf(tapMarker(page));
    expect(animations.filter((a) => a.properties.some((p) => p !== "transform" && p !== "opacity"))).toEqual([]);

    release();
    await expect(shownMac(page)).toHaveText("00:00:00:00:00:01");
    await expect(tapMarker(page)).toHaveAttribute("data-state", "shown");
    // The rings stop and only the dot stays: nothing keeps moving while the details show.
    await expect(tapMarker(page).locator(".waves")).toBeHidden();
    await expect(markedDot(page)).toBeVisible();
    await expect.poll(() => animationsOf(tapMarker(page))).toEqual([]);
  });

  test("goes when the details close, with their button or a click elsewhere", async ({ page }) => {
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x, y);
    await expect(tapMarker(page)).toHaveAttribute("data-state", "shown");
    await panel(page).getByRole("button", { name: "Close" }).click();
    await expect(tapMarker(page)).toHaveCount(0);

    await page.mouse.click(x, y);
    await expect(tapMarker(page)).toHaveAttribute("data-state", "shown");
    await page.mouse.click(150, 650);
    await expect(panel(page)).toHaveCount(0);
    await expect(tapMarker(page)).toHaveCount(0);
  });

  test("goes when the details fail to load", async ({ page }) => {
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    await page.route(
      (url) => url.pathname === "/geo/network",
      (route) => route.fulfill({ status: 500 }),
    );
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x, y);
    await expect(tapMarker(page)).toHaveCount(0);
    await expect(panel(page)).toHaveCount(0);
  });

  test("a click elsewhere while the details load drops them", async ({ page }) => {
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    const release = await holdNetworkInfo(page);
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x, y);
    await expect(tapMarker(page)).toHaveAttribute("data-state", "loading");
    await page.mouse.click(150, 650);
    await expect(tapMarker(page)).toHaveCount(0);

    release();
    await page.waitForTimeout(500);
    await expect(panel(page)).toHaveCount(0);
  });

  test("neither grows nor bursts with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await visitMap(page, { token });
    await waitForNetworkAtCenter(page);
    const release = await holdNetworkInfo(page);
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x, y);
    await expect(tapMarker(page)).toHaveAttribute("data-state", "loading");

    // The loading still shows, as a ring that blinks in place.
    await expect.poll(async () => (await animationsOf(tapMarker(page))).filter((a) => a.looping).length).toBe(1);
    const animations = await animationsOf(tapMarker(page));
    expect(animations.filter((a) => a.properties.includes("transform"))).toEqual([]);
    release();
    await expect(tapMarker(page)).toHaveAttribute("data-state", "shown");
  });
});

test.describe("the tapped network's observations", () => {
  const center = "00:00:00:00:00:01";
  // Close enough in that the stub's two observations, a few metres apart, are drawn well apart.
  const zoom = 18;
  const observationColor = [180, 34, 34]; // #B42222

  /** Whether the second observation of the network at the center is drawn, beside the network's dot. */
  async function observationDrawn(page: Page) {
    const { x, y } = await canvasCenter(page);
    const offset = offsetBetween(positionOf(center), observationsOf(center)[1], zoom);
    const color = await colorAt(page, { x: x + offset.x, y: y + offset.y });
    return color.every((channel, i) => Math.abs(channel - observationColor[i]) <= 8);
  }

  test("show while the details do, and go when they close, with their button or a click elsewhere", async ({
    page,
  }) => {
    await visitMap(page, { token, at: center, zoom });
    await waitForNetworkAtCenter(page);
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x, y);
    await expect(shownMac(page)).toHaveText(center);
    await expect.poll(() => observationDrawn(page)).toBe(true);
    await panel(page).getByRole("button", { name: "Close" }).click();
    await expect.poll(() => observationDrawn(page)).toBe(false);

    await page.mouse.click(x, y);
    await expect(shownMac(page)).toHaveText(center);
    await expect.poll(() => observationDrawn(page)).toBe(true);
    await page.mouse.click(150, 650);
    await expect(panel(page)).toHaveCount(0);
    await expect.poll(() => observationDrawn(page)).toBe(false);
  });

  test("go when the details fail to load", async ({ page }) => {
    await visitMap(page, { token, at: center, zoom });
    await waitForNetworkAtCenter(page);
    await page.route(
      (url) => url.pathname === "/geo/network",
      (route) => route.fulfill({ status: 500 }),
    );
    const observations = page.waitForResponse((response) => new URL(response.url()).pathname === "/geo/location");
    const { x, y } = await canvasCenter(page);
    await page.mouse.click(x, y);
    await observations;
    await expect(tapMarker(page)).toHaveCount(0);
    // Long enough for the observations to be drawn, had they stayed.
    await page.waitForTimeout(500);
    expect(await observationDrawn(page)).toBe(false);
  });
});
