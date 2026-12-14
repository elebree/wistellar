<script lang="ts">
  import { TimeRangeSlider, labelsEn, type TimeRangeChange } from "svelte-time-range";
  import { MediaQuery } from "svelte/reactivity";
  import { filterWithTimeRange, timeParamsOf, timeRangeFromFilter } from "#lib/time-filter.ts";
  import { readCookie, timeRulerCookie, timeRulerPinCookie, writeCookie } from "#lib/ui-cookies.ts";

  interface Props {
    /** The filter query; the slider reads and writes its `time[gt]` and `time[lt]`. */
    filter: string;
    /** The bar's height in px, for the page to keep the map's own controls above it. */
    height?: number;
    openHeight?: number;
    closedHeight?: number;
  }

  let {
    filter = $bindable(),
    height = $bindable(0),
    openHeight = $bindable(0),
    closedHeight = $bindable(0),
  }: Props = $props();

  // Shown until the filter has a range of its own: the last day.
  const now = Date.now();
  let to = $state(new Date(now));
  let from = $state(new Date(now - 24 * 60 * 60 * 1000));

  // The time parameters this slider wrote last. Reading them back would move the slider, e.g.
  // "This month" to "Nov 1 – now", so only a change from elsewhere (the filter box, a link) does.
  let written: string | undefined;

  const narrow = new MediaQuery("max-width: 639px");
  const phone = $state({ expanded: false, pinned: false });
  const large = $state({
    expanded: readCookie(timeRulerCookie) !== "closed",
    pinned: readCookie(timeRulerPinCookie) !== "unpinned",
  });
  const ruler = () => (narrow.current ? phone : large);
  const expanded = {
    get: () => ruler().expanded,
    set(open: boolean) {
      ruler().expanded = open;
      if (!narrow.current) writeCookie(timeRulerCookie, open ? "open" : "closed");
    },
  };
  const pinned = {
    get: () => ruler().pinned,
    set(pin: boolean) {
      ruler().pinned = pin;
      if (!narrow.current) writeCookie(timeRulerPinCookie, pin ? "pinned" : "unpinned");
    },
  };

  $effect(() => {
    if (timeParamsOf(filter) === written) return;
    written = undefined;
    const range = timeRangeFromFilter(filter, new Date());
    if (range) ({ from, to } = range);
  });

  // The border box, unlike offsetHeight, keeps fractions of a pixel.
  let boxSize = $state<ResizeObserverSize[]>();
  let bar: HTMLDivElement;
  let rulerExtent = 72;

  $effect(() => {
    height = boxSize?.[0]?.blockSize ?? 0;
    const card = bar.querySelector<HTMLElement>(".trs");
    const ruler = card?.querySelector<HTMLElement>(":scope > .trs-ruler");
    const extent =
      card && ruler && !ruler.hidden
        ? ruler.getBoundingClientRect().height + parseFloat(getComputedStyle(card).rowGap)
        : 0;
    if (extent > 0 && ruler?.dataset.pulled !== "pulling") rulerExtent = extent;
    closedHeight = height - extent;
    openHeight = closedHeight + rulerExtent;
  });

  function onchange(change: TimeRangeChange) {
    filter = filterWithTimeRange(filter, change.from, change.to, new Date());
    written = timeParamsOf(filter);
  }
</script>

<div class="time-filter" bind:this={bar} bind:borderBoxSize={boxSize}>
  <!-- The app is in English; dates and the first day of the week still follow the browser's locale. -->
  <TimeRangeSlider
    bind:from
    bind:to
    bind:expanded={expanded.get, expanded.set}
    bind:pinned={pinned.get, pinned.set}
    labels={labelsEn}
    ruler="collapsible"
    {onchange}
  />
</div>

<style>
  /* Over the bottom of the map. The bar itself is transparent; only the slider shows, frosted. */
  .time-filter {
    position: absolute;
    inset-inline: 0;
    bottom: 0;
    z-index: 2;
    padding: 0.375rem 0.625rem calc(0.375rem + env(safe-area-inset-bottom, 0px));
    /* No grey flash on a tap. */
    -webkit-tap-highlight-color: transparent;
    --trs-accent: var(--color-indigo-600);
    --trs-selection: color-mix(in oklch, var(--color-indigo-600) 15%, transparent);
    /* Buttons, the period group and the dropdown are a lighter layer of the same glass. */
    --trs-surface: rgb(255 255 255 / 0.5);
    --trs-track-background: rgb(255 255 255 / 0.4);
    --trs-border: rgb(15 23 42 / 0.12);
  }

  /* The same frosted glass as the network details panel. The card's padding, border width and
     corners come from the slider's --trs-card-* variables. */
  .time-filter :global(.trs[data-collapsible]) {
    border-color: rgb(255 255 255 / 0.6);
    background: var(--glass-background);
    backdrop-filter: var(--glass-filter);
    box-shadow:
      0 0 0 1px rgb(15 23 42 / 0.06),
      0 8px 24px rgb(15 23 42 / 0.12);
    /* The slider mixes its hover colour into the surface, which would be solid grey on glass. */
    --_hover: rgb(15 23 42 / 0.06);
  }

  /* The presets dialog floats over the map in the top layer: the same glass as the card. */
  .time-filter :global(.trs-periods) {
    border: 1px solid rgb(255 255 255 / 0.6);
    background: var(--glass-background);
    backdrop-filter: var(--glass-filter);
    box-shadow:
      0 0 0 1px rgb(15 23 42 / 0.06),
      0 8px 24px rgb(15 23 42 / 0.12);
  }

  /* On phones the card is a sheet docked to the bottom edge, full width, so the ruler gets every
     pixel: only a top border and rounded top corners, the safe areas inside its padding. Matches
     the narrow MediaQuery in the script. */
  @media (max-width: 639px) {
    .time-filter {
      padding: 0;
      --trs-card-padding: 8px max(8px, env(safe-area-inset-right, 0px))
        calc(8px + env(safe-area-inset-bottom, 0px)) max(8px, env(safe-area-inset-left, 0px));
      --trs-card-border-width: 1px 0 0;
      --trs-card-radius: 12px 12px 0 0;
    }
  }

  /* A touch keeps :hover until the next one, which left the tapped date text grey. */
  @media (hover: none) {
    .time-filter :global(.trs[data-collapsible]) {
      --_hover: transparent;
    }
  }

  /* What floats over the ruler stays solid. */
  .time-filter :global(.trs-knob),
  .time-filter :global(.trs-tooltip) {
    background: white;
  }
</style>
