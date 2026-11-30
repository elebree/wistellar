<script lang="ts">
  import Icon from "./Icon.svelte";
  import { networkTypeOf, shownTypes, typeColor, typesLimited } from "#lib/network-types.ts";
  import { boundedRanges, describeBounds } from "#lib/range-filters.ts";
  import { limitedPatterns } from "#lib/pattern-filters.ts";

  interface Props {
    filter: string;
    /** How many networks of each type the map draws in the view, by type code; a type without one has none yet. */
    counts?: Record<string, number>;
    /** Opens the filters pane with the focus on the control `selector` finds. */
    onopen: (selector: string) => void;
  }

  let { filter, counts, onopen }: Props = $props();

  // "1,234" in the tooltip, "1.2K" under a badge, where a count has the badge's width.
  const fullCount = new Intl.NumberFormat("en");
  const shortCount = new Intl.NumberFormat("en", { notation: "compact" });

  // Only what limits the map.
  let limitedTypes = $derived(typesLimited(filter) ? shownTypes(filter).map((code) => networkTypeOf(code)) : []);
  let countsInView = $derived(
    limitedTypes
      .flatMap((type) => (type && counts?.[type.code] !== undefined ? [`${fullCount.format(counts[type.code])} ${type.label}`] : []))
      .join(", "),
  );
  let withCounts = $derived(limitedTypes.some((type) => type && counts?.[type.code]));
  let patterns = $derived(limitedPatterns(filter));
  let bounded = $derived(boundedRanges(filter, new Date()));
  let any = $derived(limitedTypes.length > 0 || patterns.length > 0 || bounded.length > 0);
</script>

<!--
  The short form of the filters pane, in the top row left of the menu button, wrapping onto more
  lines where it runs out of room. Each button opens the pane at its control; `data-opens-filters`
  keeps the pane from taking a press on one for a press outside it. Nothing limits the map, no row.
-->
{#if any}
  <div class="summary-row maplibregl-ctrl" data-opens-filters>
    {#if limitedTypes.length > 0}
      {@const names = limitedTypes.map((type, i) => type?.label ?? shownTypes(filter)[i]).join(", ")}
      <!--
        Under each type's badge, inside the button, how many of its networks the map draws in the
        view; nothing for none. The button stays as high as the other chips, and with no count to
        show, the line goes and the badges are in the middle again. The tooltip says the same in
        words.
      -->
      <button
        type="button"
        class={["summary types", withCounts && "with-counts"]}
        aria-label="Network types: {names}"
        title={`Network types: ${names}` + (countsInView ? `\nIn view: ${countsInView}` : "")}
        onclick={() => onopen(".type-toggles button")}
      >
        {#each limitedTypes as type, i (i)}
          {#if type}
            {@const count = counts?.[type.code]}
            <span class="type-column">
              <span class="type-badge" style:--type-color={typeColor(type)}>
                <Icon svg={type.icon} class="size-5" />
              </span>
              {#if withCounts}
                <span class="type-count" data-type={type.code}>{count ? shortCount.format(count) : ""}</span>
              {/if}
            </span>
          {/if}
        {/each}
      </button>
    {/if}

    {#each patterns as { pattern, value } (pattern.name)}
      <!-- The pattern as typed, cut short with an ellipsis where it is long. -->
      <button
        type="button"
        class="summary pattern"
        aria-label="{pattern.label}: {value}"
        title="{pattern.label}: {value}"
        onclick={() => onopen(`[data-pattern="${pattern.name}"] input`)}
      >
        <Icon svg={pattern.icon} class="size-5" />
        <span>{value}</span>
      </button>
    {/each}

    {#each bounded as { range, bounds } (range.name)}
      {@const text = describeBounds(range, bounds)}
      <!-- An icon with the numbers: "⏱ over 1 h". -->
      <button
        type="button"
        class="summary range"
        aria-label="{range.label}: {text}"
        title="{range.label}: {text}"
        onclick={() => onopen(`[data-range="${range.name}"] input`)}
      >
        <Icon svg={range.icon} class="size-5" />
        {text}
      </button>
    {/each}
  </div>
{/if}

<style>
  .summary-row {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 8px;
    /* 10px margin on each side, plus the 36px menu button and a 10px gap before it. */
    max-width: calc(100vw - 66px);
  }

  .summary-row .summary {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    height: 36px;
    border: 1px solid var(--color-gray-300);
    border-radius: 18px;
    background: rgb(255 255 255 / 0.8);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
  }

  .summary-row .summary.types {
    gap: 4px;
    padding-inline: 9px;
  }

  /* A badge with its count under it, as wide as the badge: a wider count spills out evenly on both
     sides. */
  .summary-row .summary.types .type-column {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: 20px;
  }

  /* The badges move up, and the count's line comes under them, in the same 36px. */
  .summary-row .summary.types.with-counts {
    align-items: flex-start;
    padding-block: 3px 1px;
  }

  .summary-row .summary.types .type-count {
    height: 10px;
    font-size: 10px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    line-height: 10px;
    color: var(--color-gray-700);
    white-space: nowrap;
  }

  .summary-row .summary.range,
  .summary-row .summary.pattern {
    gap: 6px;
    padding-inline: 10px 13px;
    font-size: 0.875rem;
    color: var(--color-gray-900);
    white-space: nowrap;
  }

  .summary-row .summary.range :global(.icon),
  .summary-row .summary.pattern :global(.icon) {
    color: var(--color-indigo-600);
  }

  .summary-row .summary.pattern {
    max-width: 14rem;
  }

  .summary-row .summary.pattern span {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .summary-row .summary:hover {
    background: color-mix(in srgb, var(--color-gray-100) 90%, transparent);
  }

  .summary-row .summary:focus-visible {
    outline: 2px solid var(--color-indigo-600);
    outline-offset: 1px;
  }
</style>
