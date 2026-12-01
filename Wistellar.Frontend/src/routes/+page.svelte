<script lang="ts">
  import "../app.css";
  import { onMount } from "svelte";
  import MapLibre from "../components/MapLibre.svelte";
  import Login from "../components/Login.svelte";
  import ImportFiles from "../components/ImportFiles.svelte";
  import AppMenu, { type MenuItem } from "../components/AppMenu.svelte";
  import NetworkPanel from "../components/NetworkPanel.svelte";
  import TimeFilter from "../components/TimeFilter.svelte";
  import Filters from "../components/Filters.svelte";
  import FilterSummary from "../components/FilterSummary.svelte";
  import { auth } from "#lib/auth.svelte.ts";
  import { loadSavedFilter, loadSavedView, saveFilter, saveView, type MapView } from "#lib/saved-view.ts";
  import { filterParams } from "#lib/filter-query.ts";
  import signInIcon from "lucide-static/icons/log-in.svg?raw";
  import signOutIcon from "lucide-static/icons/log-out.svg?raw";
  import userIcon from "lucide-static/icons/circle-user.svg?raw";
  import uploadIcon from "lucide-static/icons/upload.svg?raw";
  import Icon from "../components/Icon.svelte";
  import { page } from "$app/state";
  import { afterNavigate, goto } from "$app/navigation";

  const defaultView: MapView = { zoom: 1.1, lat: 21.76, lon: 8.53 };
  // Where the map is, for the URL: the start's view until the map reports its own.
  let view = defaultView;
  // The view the map is told to show: the start's, then each one the back and forward buttons go to.
  let shownView = $state.raw(defaultView);
  // The URL as the page last wrote it, or as the back and forward buttons brought it.
  let writtenUrl: string | undefined;
  // How long the map has to stay at a view for that view to keep its history entry.
  const stayTime = 2000;
  // Whether the current history entry stays when the view changes, rather than taking the new view:
  // it has the start, a filter change, a view the map stayed at, or the back or forward buttons
  // brought it.
  let entryKept = true;
  let stayTimer: ReturnType<typeof setTimeout> | undefined;
  // Whether the map's last move followed the location.
  let followed = false;
  // Types in the toggles' order, so switching one off and on again gives back the same filter.
  let filter = $state<string>("type=W|B|E|G|C|D|L|N&ssid=_%&time[gt]=1d");
  let importOpen = $state(false);
  let dataVersion = $state(0);
  let network = $state<Record<string, unknown>>();
  // How many networks of each type the map draws in the view, for the short form of the filter.
  let counts = $state<Record<string, number>>();
  let filters = $state<Filters>();
  let timeFilterHeight = $state(0);
  let timeFilterOpenHeight = $state(0);
  let timeFilterClosedHeight = $state(0);
  // The short form of the filter in the top row, for the details panel to start below it.
  let topControlsHeight = $state(0);

  // New entries go here; `visible` decides when each one shows.
  const menuItems: MenuItem[] = [
    {
      id: "sign-in",
      label: "Sign in",
      icon: signInIcon,
      visible: () => !auth.signedIn,
      action: () => auth.openSignIn(),
    },
    {
      id: "import-files",
      label: "Import files",
      icon: uploadIcon,
      visible: () => auth.signedIn,
      action: () => (importOpen = true),
    },
    {
      id: "sign-out",
      label: "Sign out",
      icon: signOutIcon,
      visible: () => auth.signedIn,
      action: () => auth.signOut(),
    },
  ];

  onMount(() => {
    auth.restore();

    // A view or filter in the URL, from a link or a reload, wins. Without one, as when the
    // installed app starts, the last ones come back.
    const linked = readUrl(page.url.search);
    view = shownView = linked.view ?? loadSavedView() ?? view;
    // A link's view is kept for the next start too, though the map doesn't move.
    saveView(view);
    filter = linked.filter ?? loadSavedFilter() ?? filter;
  });

  // Each filter change, and each view the map stayed at, is a history entry of its own. Back and
  // forward bring one of them into the URL, and the map and the filter go there with it.
  afterNavigate(({ type, to }) => {
    if (type !== "popstate" || !to) return;
    const linked = readUrl(to.url.search);
    if (linked.view) {
      view = shownView = linked.view;
      saveView(view);
    }
    if (linked.filter) filter = linked.filter;
    followed = false;
    keepEntry();
    // The entry is there already: the filter's write below must not add it again.
    writtenUrl = urlOf(view, filter);
  });

  // The first run comes after onMount has picked the view and the filter.
  $effect(() => {
    saveFilter(filter);
    if (writeUrl()) keepEntry();
  });

  $effect(() => {
    if (!auth.signedIn) importOpen = false;
  });

  /** The view and the filter in a URL's query, each where it has any of its parameters. */
  function readUrl(query: string): { view?: MapView; filter?: string } {
    const params = new URLSearchParams(query);
    let view: MapView | undefined;
    if (["lat", "lon", "z"].some((name) => params.has(name))) {
      view = {
        lat: parseFloat(params.get("lat") ?? String(defaultView.lat)),
        lon: parseFloat(params.get("lon") ?? String(defaultView.lon)),
        zoom: parseFloat(params.get("z") ?? String(defaultView.zoom)),
      };
    }

    params.delete("lat");
    params.delete("lon");
    params.delete("z");
    // Decoded, `+` included: the filter's values are plain text.
    const filter = Array.from(params, ([name, value]) => `${name}=${value}`).join("&");
    return { view, filter: filter || undefined };
  }

  function urlOf(view: MapView, filter: string) {
    const params = new URLSearchParams();
    params.set("z", view.zoom.toFixed(1));
    params.set("lat", view.lat.toFixed(7));
    params.set("lon", view.lon.toFixed(7));
    // The filter replaces everything else, so a parameter taken out of the filter (the slider
    // drops `time[lt]` for "Last 24 hours") leaves the URL as well.
    for (const [name, value] of filterParams(filter)) params.set(name, value);
    return `${window.location.pathname}?${params.toString()}`;
  }

  /**
   * Writes the view and the filter into the URL, the whole of it from the page's state. Built on the
   * URL instead, a write would lose what an earlier one had added: `goto` changes the URL only when
   * its navigation is done, and a newer navigation cancels the one still on its way. At the start,
   * the map reporting its view would drop the filter that way.
   *
   * A change adds a history entry, for the back button to return to. The start's own write and
   * `replace` change the current entry instead, and a URL already written writes nothing.
   * Returns whether it wrote.
   */
  function writeUrl(replace = false) {
    if (typeof window === "undefined") return false; // Skip on server

    const url = urlOf(view, filter);
    if (url === writtenUrl) return false;
    replace ||= writtenUrl === undefined;
    writtenUrl = url;
    goto(url, { reset: false, replace });
    return true;
  }

  function keepEntry() {
    clearTimeout(stayTimer);
    entryKept = true;
  }

  function onChangeView(changed: MapView, following: boolean) {
    view = changed;
    saveView(view);
    // A view the map didn't stay at gives its entry to the next one. While the map follows the
    // location, its moves keep updating the entry the first one added.
    const replace = !entryKept || (following && followed);
    followed = following;
    if (!writeUrl(replace)) return;
    entryKept = false;
    clearTimeout(stayTimer);
    stayTimer = setTimeout(keepEntry, stayTime);
  }

  // Moving on before `stayTime` is up leaves the entry to the view the move ends at.
  const onMoveStart = () => clearTimeout(stayTimer);
</script>

{#snippet signedInAs()}
  <div class="flex items-center gap-3">
    <Icon svg={userIcon} class="size-5 text-gray-400" />
    <span class="truncate text-sm font-medium text-gray-900">
      <span class="sr-only">Signed in as</span>
      {auth.userName}
    </span>
  </div>
{/snippet}

<div class="app">
  <div
    class={["map-area", auth.signedIn && "has-time-filter"]}
    style:--time-filter-height="{auth.signedIn ? timeFilterHeight : 0}px"
    style:--time-filter-open-height="{auth.signedIn ? timeFilterOpenHeight : 0}px"
    style:--time-filter-closed-height="{auth.signedIn ? timeFilterClosedHeight : 0}px"
    style:--top-controls-height="{topControlsHeight}px"
  >
    <MapLibre
      {filter}
      {onChangeView}
      {onMoveStart}
      view={shownView}
      signedIn={auth.signedIn}
      {dataVersion}
      bind:network
      bind:counts
    >
      {#snippet controls()}
        {#if auth.signedIn}
          <Filters bind:this={filters} bind:filter />
        {/if}
      {/snippet}
    </MapLibre>
    <div class="maplibregl-control-container">
      {#if network}
        <NetworkPanel properties={network} onclose={() => (network = undefined)} />
      {/if}
      <div
        class={["top-controls maplibregl-ctrl-top-left", network && "max-sm:invisible"]}
        bind:clientHeight={topControlsHeight}
      >
        {#if auth.signedIn}
          <FilterSummary {filter} {counts} onopen={(selector) => filters?.show(selector)} />
        {/if}
      </div>
      <!-- On phones the details panel takes the top, and its close button the menu button's place. -->
      <div class={["maplibregl-ctrl-top-right", network && "max-sm:invisible"]}>
        <AppMenu
          items={menuItems}
          header={auth.signedIn ? signedInAs : undefined}
        />
      </div>
    </div>
    {#if auth.signedIn}
      <TimeFilter
        bind:filter
        bind:height={timeFilterHeight}
        bind:openHeight={timeFilterOpenHeight}
        bind:closedHeight={timeFilterClosedHeight}
      />
    {/if}
  </div>
  <Login />
  {#if auth.signedIn && importOpen}
    <ImportFiles
      onclose={() => (importOpen = false)}
      onimport={() => (dataVersion += 1)}
    />
  {/if}
</div>

<style>
  /* Holds the floated controls, so that its height is theirs. */
  .top-controls {
    display: flow-root;
  }

  .map-area {
    position: relative;
    height: 100dvh;
  }

  /*
   * The round buttons over the map: the menu button, the funnel (both `map-button`) and MapLibre's
   * location, zoom and compass buttons. Slightly see-through white, a 1px gray edge, 36px across.
   * MapLibre.svelte joins the zoom buttons and draws the icons.
   *
   * The corner classes make these beat MapLibre's own rules, which go up to three classes and an
   * element for the hover color and the focus corners.
   */
  .map-area
    :global(:is(.maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right) :is(.map-button, .maplibregl-ctrl-group button)) {
    width: 36px;
    height: 36px;
    padding: 0;
    border: 1px solid var(--color-gray-300);
    border-radius: 50%;
    background: rgb(255 255 255 / 0.8);
    color: var(--color-gray-600);
    box-shadow: none;
    -webkit-tap-highlight-color: transparent;
  }

  .map-area :global(:is(.maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right) .map-button) {
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }

  .map-area
    :global(
      :is(.maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right)
        :is(.map-button, .maplibregl-ctrl-group button):not(:disabled, .active, .maplibregl-ctrl-geolocate-active):hover
    ) {
    background: color-mix(in srgb, var(--color-gray-100) 90%, transparent);
  }

  /* Switched on: the funnel while the filter limits the map, the location button while the map
     follows the location. */
  .map-area
    :global(
      :is(.maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right)
        :is(.map-button.active, .maplibregl-ctrl-group .maplibregl-ctrl-geolocate-active)
    ) {
    color: var(--color-indigo-600);
    background: color-mix(in srgb, var(--color-indigo-600) 14%, rgb(255 255 255 / 0.8));
    border-color: color-mix(in srgb, var(--color-indigo-600) 45%, white);
  }

  .map-area
    :global(
      :is(.maplibregl-ctrl-top-right, .maplibregl-ctrl-bottom-right)
        :is(.map-button, .maplibregl-ctrl-group button):focus-visible
    ) {
    outline: 2px solid var(--color-indigo-600);
    outline-offset: 1px;
  }

  /* The time range bar lies over the bottom of the map; MapLibre's corner controls move up. */
  .map-area :global(.maplibregl-ctrl-bottom-left) {
    bottom: var(--time-filter-height, 0px);
  }

  .map-area :global(.maplibregl-ctrl-bottom-right) {
    bottom: var(--time-filter-open-height, 0px);
  }

  .map-area.has-time-filter :global(.maplibregl-ctrl-bottom-right > .maplibregl-ctrl-attrib) {
    position: absolute;
    right: 0;
    bottom: calc(var(--time-filter-closed-height, 0px) - var(--time-filter-open-height, 0px));
  }

  .map-area :global(.maplibregl-ctrl-bottom-right > .maplibregl-ctrl-attrib.maplibregl-compact-show) {
    /* MapLibre's attribution leaves its padding out of the width. */
    box-sizing: border-box;
    width: max-content;
    max-width: calc(100vw - 20px);
  }

  .map-area :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-attrib-button) {
    top: auto;
    bottom: 0;
  }

  :global(body) {
    margin: 0;
  }
</style>
