<script lang="ts">
  import "maplibre-gl/dist/maplibre-gl.css";
  import { onMount, onDestroy, untrack, type Snippet } from "svelte";
  import { page } from "$app/state";
  import { api, handleMapError, transformRequest } from "#lib/api.ts";
  import { hideSplash } from "#lib/splash.ts";
  import {
    filterWithoutTypes,
    listedTypes,
    networkLayers,
    networkTypes,
    type NetworkLayer,
  } from "#lib/network-types.ts";
  import { toQueryString } from "#lib/filter-query.ts";
  import { attributionCookie, readCookie, writeCookie } from "#lib/ui-cookies.ts";
  import { TapMarker, type TapState } from "#lib/tap-marker.ts";
  import type { MapView } from "#lib/saved-view.ts";

  import {
    Map,
    LngLat,
    NavigationControl,
    GeolocateControl,
    setWorkerUrl,
    type FilterSpecification,
    type GeoJSONSource,
    type MapMouseEvent,
    type MapGeoJSONFeature,
    type IControl,
    type Point,
    type Subscription,
  } from "maplibre-gl";
  import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
  import type { Feature, FeatureCollection, Geometry, Position } from "geojson";

  setWorkerUrl(workerUrl);

  interface Props {
    filter: string;
    /**
     * The view to show: the start's, then each one the page moves the map to, which it flies to.
     * Each new object moves the map, even to where it already is. The map doesn't report these back
     * through `onChangeView`, nor where a flight to one ends when something cuts it short.
     */
    view: MapView;
    /** Network tiles need a signed-in user, so their source and layers exist only while this is true. */
    signedIn: boolean;
    /** Incremented after an import to reload the visible network tiles. */
    dataVersion?: number;
    /**
     * Called each time the map comes to rest somewhere it was moved to: by a gesture, a button, or on
     * its own to follow the location (`following`).
     */
    onChangeView?: (view: MapView, following: boolean) => void;
    /**
     * Called when a gesture, a button or following the location starts to move the map away from
     * where it is. A resize doesn't, though it moves the map too.
     */
    onMoveStart?: () => void;
    /**
     * Details of the network last clicked, for the page to show. Cleared by a click on an empty spot of
     * the map, an import and a sign-out; the page clears it to close its panel.
     */
    network?: Record<string, unknown>;
    /**
     * How many networks of each type the map draws in the view, by type code, counted each time the
     * map comes to rest. It counts what is drawn: only the types shown, and of those only the ones
     * the shown tiles hold, so a type switched on gets its count once its tiles have loaded.
     * `undefined` until the first count and while signed out.
     */
    counts?: Record<string, number>;
    /**
     * The page's own buttons for the column down the right edge, on top of the zoom buttons. The
     * page gives them and the map's buttons one look.
     */
    controls?: Snippet;
  }

  let {
    filter,
    view,
    signedIn,
    dataVersion = 0,
    onChangeView,
    onMoveStart,
    network = $bindable(),
    counts = $bindable(),
    controls,
  }: Props = $props();

  let map: Map;
  let mapContainer: HTMLElement;
  let controlsElement = $state<HTMLElement>();
  let styleLoaded = $state(false);
  /** Facing north, flat and level: the compass has nothing to reset and hides. */
  let northUp = $state(true);
  let selection = $state<string>();
  let networkSubscriptions: Subscription[] = [];

  /** The network last tapped, where it is drawn and in its layer's color, for `tapMarker`. */
  let tapped = $state.raw<{ id: string; position: LngLat; color: string }>();
  /** The network whose details are on their way. */
  let loadingId = $state<string>();
  /** The network whose details are in `network`. */
  let shownId = $state<string>();
  /**
   * The tapped network's mark stays while its details load and while they show. A filter change
   * drops details still loading but keeps those that show; any other network's details, or none,
   * end the mark.
   */
  const tapState = $derived.by((): TapState | undefined => {
    if (!tapped) return undefined;
    if (loadingId === tapped.id && selection === tapped.id) return "loading";
    if (network && shownId === tapped.id) return "shown";
    return undefined;
  });
  let tapMarker: { for: typeof tapped; marker: TapMarker } | undefined;

  /*
   * Every filter that needs new tiles, and every reload after an import, gets a vector source of
   * its own: `networks-1`, `networks-2`, … MapLibre's `setTiles` on one source would refetch each
   * tile without cancelling the request still running for the old URL, and draw that one's
   * response too when it arrives, so quick filter changes piled up requests. Removing a source
   * does cancel the requests of its tiles that are still loading.
   *
   * The newest source that has finished loading stays on screen until the next one has, so the
   * networks don't blink out on every change. Any other older source goes at once.
   *
   * Types are switched off one after another to get to the ones wanted, so a change of the types
   * alone needs no new tiles while the current source holds every type shown: each network in a
   * tile carries its type, and the layers hide the others (`showTypes`). A type it doesn't hold
   * waits `typeLoadDelay` for more to be switched on before the tiles load.
   */
  let networkGeneration = 0;
  /**
   * Oldest first; the last one has the current filter, or the same with more types. At most the
   * shown one and the current one.
   */
  let networkSources: string[] = [];
  let shownNetworkSource: string | undefined;
  /** The filter the last of `networkSources` loaded its tiles with. */
  let networkFilter = "";
  /** The filter each of `networkSources` loaded its tiles with. */
  let sourceFilters: Record<string, string> = {};
  /** The source, view and filter `counts` were counted for, to count only when one changed. */
  let countedFor = "";
  const typeLoadDelay = 300;
  let pendingLoad: ReturnType<typeof setTimeout> | undefined;
  let pointerOverNetwork = false;

  const geojsonSource = "geojson";
  // The API is served from the same origin as the SPA.
  const apiHost = page.url.protocol + "//" + page.url.host;
  const networkTilesUrl = `${apiHost}/geo/tiles/{z}/{x}/{y}.pbf`;
  const networkInfoUrl = `${apiHost}/geo/network?bssid={bssid}`;
  const locationsUrl = `${apiHost}/geo/location?bssid={bssid}`;
  const mapStyle = "liberty.json";

  let locationsMinLevel = -100;

  // Drawn bottom to top: bluetooth, wifi, cell.
  const layerNames = ["bluetooth", "wifi", "cell"] as const;
  /** A network's dot, in CSS pixels; a click this near its position lands on it. */
  const dotRadius = 4;
  const layerIdsOf = (source: string) => layerNames.map((layer) => `${source}-${layer}`);
  const networkLayerIds = () => networkSources.flatMap(layerIdsOf);

  /**
   * The page knows the views it gives, so the moves to them aren't reported: each event of such a
   * move carries this, and the end of a movement it cuts short (inertia, following the location)
   * comes while `showingView`, before flyTo or jumpTo returns.
   */
  const pageViewEvent = { pageView: true };
  let showingView = false;
  $effect(() => showView(view));
  /** Whether the location control makes the move, to follow the location. */
  const isFollowing = (event: object) => (event as { geolocateSource?: boolean }).geolocateSource === true;

  function showView({ zoom, lat, lon }: MapView) {
    if (!map) return;
    const camera = { center: { lat, lng: lon }, zoom };
    showingView = true;
    try {
      // Until the base map has drawn there's nothing to fly from, and the start's view is set
      // that early. flyTo jumps by itself where the system asks for reduced motion.
      if (untrack(() => styleLoaded)) map.flyTo(camera, pageViewEvent);
      else map.jumpTo(camera, pageViewEvent);
    } finally {
      showingView = false;
    }
  }

  // Reactive updates
  $effect(() => {
    updateSelection(selection);
  });
  $effect(() => {
    if (!styleLoaded) return;
    if (signedIn) untrack(startNetworks);
    else untrack(stopNetworks);
  });
  $effect(() => {
    const current = filter;
    untrack(() => {
      selection = undefined;
      if (networkSources.length > 0) applyFilter(current);
    });
  });
  $effect(() => markTap(tapped, tapState));
  $effect(() => {
    if (!network && !loadingId) selection = undefined;
  });
  $effect(() => {
    if (dataVersion === 0) return;
    untrack(() => {
      network = undefined;
      selection = undefined;
      if (networkSources.length > 0) loadNetworks(filter);
    });
  });

  async function updateSelection(bssid: string | undefined) {
    const source = map?.getSource(geojsonSource) as GeoJSONSource | undefined;

    if (!bssid) {
      source?.setData({ type: "FeatureCollection", features: [] });
      return;
    }

    let data: FeatureCollection;
    try {
      data = await getLocationInfo(bssid);
    } catch (error) {
      console.error(error);
      return;
    }
    // The selection may have changed, or been cleared by a sign-out, while this was loading.
    if (selection !== bssid) return;

    const colorize = false;
    if (colorize) {
      const param = "level"; // "altitude", "time"
      const levels = data.features
        .map((v) => v.properties?.[param] as number)
        .filter((v) => v !== undefined);

      const minLevel = Math.min(...levels);
      const maxLevel = Math.max(...levels);
      map.setPaintProperty(geojsonSource, "circle-color", [
        "interpolate",
        ["linear"],
        ["get", param],
        minLevel,
        "black",
        maxLevel,
        "orange",
      ]);
    }
    source?.setData(data);
  }

  async function getNetworkInfo(id: string): Promise<Feature | undefined> {
    const res = await api.get<FeatureCollection>(
      networkInfoUrl.replaceAll("{bssid}", id),
    );
    return res.data.features[0];
  }

  async function getLocationInfo(id: string): Promise<FeatureCollection> {
    const res = await api.get<FeatureCollection>(
      locationsUrl.replaceAll("{bssid}", id),
    );
    return res.data;
  }

  function startNetworks() {
    if (networkSources.length > 0) return;

    networkSubscriptions = [
      map.on("click", onMapClick),
      map.on("mousemove", onMapMouseMove),
      map.on("sourcedata", (e) => {
        if (e.sourceId === networkSources.at(-1)) settleNetworks();
      }),
      // A failed tile fires no `sourcedata`; the source still counts as loaded then.
      map.on("idle", () => {
        settleNetworks();
        countNetworks();
      }),
    ];
    loadNetworks(filter);
  }

  function stopNetworks() {
    for (const subscription of networkSubscriptions) subscription.unsubscribe();
    networkSubscriptions = [];

    for (const source of networkSources) removeNetworkSource(source);
    cancelPendingLoad();
    networkFilter = "";

    pointerOverNetwork = false;
    map.getCanvas().style.cursor = "";
    network = undefined;
    selection = undefined;
    counts = undefined;
    countedFor = "";
  }

  /**
   * Shows the networks for `filter`: from the tiles there are when only the types changed and they
   * hold every type shown, else from new ones, which wait a moment when only types were switched on.
   */
  function applyFilter(filter: string) {
    cancelPendingLoad();
    const types = listedTypes(filter);
    showTypes(types);
    if (filterWithoutTypes(filter) !== filterWithoutTypes(networkFilter)) loadNetworks(filter);
    else if (!holdsTypes(listedTypes(networkFilter), types)) {
      pendingLoad = setTimeout(() => loadNetworks(filter), typeLoadDelay);
    }
  }

  /** Whether tiles loaded for the `loaded` types have every one of the `wanted`; `undefined` is every type. */
  function holdsTypes(loaded: string[] | undefined, wanted: string[] | undefined) {
    if (!loaded) return true;
    return wanted !== undefined && wanted.every((type) => loaded.includes(type));
  }

  /** Hides every network but those of `types` in the network layers; `undefined` shows all. */
  function showTypes(types: string[] | undefined) {
    const filter: FilterSpecification | null = types ? ["in", ["get", "type"], ["literal", types]] : null;
    for (const id of networkLayerIds()) map.setFilter(id, filter);
  }

  function cancelPendingLoad() {
    clearTimeout(pendingLoad);
    pendingLoad = undefined;
  }

  /**
   * Loads the networks for `filter` into a new source, and drops older ones that are still loading.
   * Its tiles hold only the filter's types, so its layers hide none until a type is switched off.
   */
  function loadNetworks(filter: string) {
    cancelPendingLoad();
    networkFilter = filter;
    const source = `networks-${++networkGeneration}`;
    map.addSource(source, {
      type: "vector",
      maxzoom: 14,
      tiles: [`${networkTilesUrl}?${toQueryString(filter)}`],
    });

    for (const layer of layerNames) {
      // Below the selection layer, so a selected network's observations stay on top. That also
      // puts them above the older sources' layers.
      map.addLayer(
        {
          id: `${source}-${layer}`,
          type: "circle",
          source,
          "source-layer": layer,
          paint: {
            "circle-radius": dotRadius,
            "circle-color": networkLayers[layer],
          },
        },
        geojsonSource,
      );
    }

    for (const old of networkSources) {
      if (old !== shownNetworkSource) removeNetworkSource(old);
    }
    networkSources.push(source);
    sourceFilters[source] = filter;
  }

  /** Once the current source has loaded, it is the one shown, and the older one can go. */
  function settleNetworks() {
    const current = networkSources.at(-1);
    if (!current || current === shownNetworkSource || !map.isSourceLoaded(current)) return;
    shownNetworkSource = current;
    for (const old of networkSources.slice(0, -1)) removeNetworkSource(old);
  }

  function removeNetworkSource(source: string) {
    for (const id of layerIdsOf(source)) {
      if (map.getLayer(id)) map.removeLayer(id);
    }
    if (map.getSource(source)) map.removeSource(source);
    networkSources = networkSources.filter((s) => s !== source);
    delete sourceFilters[source];
    if (shownNetworkSource === source) shownNetworkSource = undefined;
  }

  /**
   * Counts the networks the shown source draws in the view into `counts`, by type. A network near a
   * tile's edge can come in two tiles, so each counts once. The types shown that its tiles hold but
   * none of which are in view count 0; types they don't hold get no count.
   */
  function countNetworks() {
    const source = shownNetworkSource;
    if (!source) return;
    const view = [source, map.getBounds().toArray().join(), filter].join(" ");
    if (view === countedFor) return;
    countedFor = view;

    const held = listedTypes(sourceFilters[source]);
    const shown = listedTypes(filter) ?? networkTypes.map((type) => type.code);
    const next: Record<string, number> = {};
    for (const code of shown) if (!held || held.includes(code)) next[code] = 0;

    const seen = new Set<unknown>();
    for (const feature of map.queryRenderedFeatures({ layers: layerIdsOf(source) })) {
      const id = feature.id ?? feature.properties?._NetTopologySuite_id;
      if (seen.has(id)) continue;
      seen.add(id);
      const type = String(feature.properties?.type);
      next[type] = (next[type] ?? 0) + 1;
    }
    counts = next;
  }

  /**
   * How far from a network's position a click may land and still pick it, in CSS pixels; the dots
   * are 8px across. A fingertip covers far more than a mouse pointer: touch targets are made about
   * 48px across.
   */
  const mouseReach = 10;
  const touchReach = 24;

  /** The reach for the device that clicked. */
  function reachOf(event: MouseEvent): number {
    // Current browsers send a click as a pointer event; for older ones, the screen's main pointer.
    const pointerType = (event as Partial<PointerEvent>).pointerType;
    const coarse = pointerType ? pointerType !== "mouse" : matchMedia("(pointer: coarse)").matches;
    return coarse ? touchReach : mouseReach;
  }

  function positionsOf(geometry: Geometry): Position[] {
    if (geometry.type === "Point") return [geometry.coordinates];
    if (geometry.type === "MultiPoint") return geometry.coordinates;
    return [];
  }

  /**
   * The network drawn nearest to `point`, if one is within `reach` pixels of it, and where it is
   * drawn. Layers come and go with each filter, so this queries them all.
   */
  function networkAt(point: Point, reach: number) {
    const box: [[number, number], [number, number]] = [
      [point.x - reach, point.y - reach],
      [point.x + reach, point.y + reach],
    ];
    const near = map.unproject(point);
    let nearest: { feature: MapGeoJSONFeature; position: LngLat; distance: number } | undefined;
    // Topmost first, and only a nearer one replaces it: of networks drawn on top of each other,
    // the one on top wins.
    for (const feature of map.queryRenderedFeatures(box, { layers: networkLayerIds() })) {
      for (const [lng, lat] of positionsOf(feature.geometry)) {
        // Tiles give longitudes within ±180°, while the map may show a copy of the world beside it.
        const position = new LngLat(lng + 360 * Math.round((near.lng - lng) / 360), lat);
        const distance = map.project(position).dist(point);
        if (distance <= dotRadius) return { feature, position, distance };
        if (distance <= reach && distance < (nearest?.distance ?? Infinity)) {
          nearest = { feature, position, distance };
        }
      }
    }
    return nearest;
  }

  /** A pointer cursor wherever a click would pick a network. */
  function onMapMouseMove(e: MapMouseEvent) {
    const over = networkAt(e.point, mouseReach) !== undefined;
    if (over === pointerOverNetwork) return;
    pointerOverNetwork = over;
    map.getCanvas().style.cursor = over ? "pointer" : "";
  }

  /**
   * One listener for the whole map: a click picks the network on top under it, or the nearest within
   * reach, even where points of several layers overlap. A click out of reach of every network closes
   * the details and drops any still loading.
   */
  function onMapClick(e: MapMouseEvent) {
    const hit = networkAt(e.point, reachOf(e.originalEvent));
    if (hit) {
      selectNetwork(hit.feature, hit.position);
      return;
    }
    selection = undefined;
    network = undefined;
  }

  async function selectNetwork(feature: MapGeoJSONFeature, position: LngLat) {
    const id = feature.id ?? feature.properties?._NetTopologySuite_id;
    selection = id;
    loadingId = id;
    tapped = { id, position, color: networkLayers[feature.sourceLayer as NetworkLayer] };

    let info: Feature | undefined;
    try {
      info = await getNetworkInfo(id);
    } catch (error) {
      console.error(error);
      // Don't leave the previous network's details up next to this network's observations.
      if (selection === id) network = undefined;
      return;
    } finally {
      if (loadingId === id) loadingId = undefined;
    }
    // Another click, a filter change or a sign-out happened while this was loading.
    if (selection !== id) return;

    shownId = id;
    network = info?.properties ?? { bssid: id };
  }

  /** Puts the mark on the tapped network, moves it on with the details, and takes it off. */
  function markTap(tap: typeof tapped, state: TapState | undefined) {
    if (tapMarker && (tapMarker.for !== tap || !state)) {
      tapMarker.marker.remove();
      tapMarker = undefined;
    }
    if (!tap || !state) return;
    // A new one for each tap, even of the same network, so that it bursts again.
    tapMarker ??= { for: tap, marker: new TapMarker(map, tap.position, tap.color) };
    tapMarker.marker.state = state;
  }

  function keepAttributionCollapsed(container: HTMLElement) {
    const attribution = container.querySelector<HTMLElement>(".maplibregl-ctrl-attrib");
    if (!attribution) return;
    const shown = "maplibregl-compact-show";
    let hidden = readCookie(attributionCookie) === "hidden";
    const collapse = () => {
      if (hidden && attribution.classList.contains(shown)) attribution.classList.remove(shown);
    };
    // Captured before MapLibre's listener on the button toggles the class: the observer runs in
    // between, so it has to know the user's choice by then.
    attribution.addEventListener(
      "click",
      (event) => {
        const button = (event.target as Element).closest(".maplibregl-ctrl-attrib-button");
        if (!button || !attribution.classList.contains("maplibregl-compact")) return;
        hidden = attribution.classList.contains(shown);
        writeCookie(attributionCookie, hidden ? "hidden" : "shown");
      },
      { capture: true },
    );
    new MutationObserver(collapse).observe(attribution, { attributeFilter: ["class"] });
    collapse();
  }

  /** A MapLibre control made of an element that already exists. */
  function elementControl(element: HTMLElement): IControl {
    return {
      onAdd: () => element,
      onRemove: () => element.remove(),
    };
  }

  function setupMap() {
    map = new Map({
      style: mapStyle,
      center: [view.lon, view.lat],
      minZoom: 3,
      zoom: view.zoom,
      container: mapContainer,
      transformRequest,
    });
    map.on("error", (ev) => {
      if (!handleMapError(ev)) console.error(ev);
    });
    keepAttributionCollapsed(map.getContainer());
    // Once per movement, where it ends: after a drag's inertia, and once for a pinch that zooms and
    // pans. The location control tags the moves it makes to follow the location.
    map.on("moveend", (event) => {
      if (showingView || "pageView" in event || !onChangeView) return;
      const { lat, lng } = map.getCenter();
      onChangeView({ zoom: map.getZoom(), lat, lon: lng }, isFollowing(event));
    });
    // Input starts a movement with its DOM event; a resize starts one with nothing.
    map.on("movestart", (event) => {
      if (event.originalEvent || isFollowing(event)) onMoveStart?.();
    });

    map.on("move", () => {
      northUp = [map.getBearing(), map.getPitch(), map.getRoll()].every((angle) => Math.abs(angle) < 0.01);
    });

    // MapLibre stacks a bottom corner's controls upwards, each added one on top of the last. Down
    // the right edge that makes: the page's controls, zoom, location, compass. Zoom and compass are
    // two navigation controls so that the location button can go between them.
    map.addControl(
      new NavigationControl({
        visualizePitch: true,
        visualizeRoll: true,
        showZoom: false,
        showCompass: true,
      }),
      "bottom-right",
    );

    map.addControl(
      new GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: true,
      }),
      "bottom-right",
    );

    map.addControl(new NavigationControl({ showZoom: true, showCompass: false }), "bottom-right");

    // The element stays Svelte's: MapLibre only moves it into the corner.
    if (controlsElement) map.addControl(elementControl(controlsElement), "bottom-right");

    map.on("load", () => {
      map.addSource(geojsonSource, {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: [],
        },
      });

      map.addLayer({
        id: geojsonSource,
        type: "circle",
        source: geojsonSource,
        paint: {
          "circle-radius": 4,
          "circle-color": "#B42222",
        },
        filter: ["==", "$type", "Point"],
      });

      // The network layers are added by an effect once the style is ready, if signed in.
      styleLoaded = true;
      // The base map has drawn for the first time, so the startup screen can go.
      hideSplash();
    });
  }

  onMount(setupMap);
  onDestroy(() => {
    cancelPendingLoad();
    map?.remove();
  });
</script>

<div class="map-wrap" class:north-up={northUp}>
  <div class="map" bind:this={mapContainer}></div>
  {#if controls}
    <!-- Moved into the map's bottom right corner once the map is set up. -->
    <div class="maplibregl-ctrl page-controls" bind:this={controlsElement}>
      {@render controls()}
    </div>
  {/if}
</div>

<style>
  .map-wrap {
    position: relative;
    width: 100%;
    height: 100%;
  }

  .map {
    position: absolute;
    width: 100%;
    height: 100%;
  }

  /*
   * The column down the right edge: the page's buttons, then MapLibre's zoom, location and compass
   * buttons, 10px apart. The page gives all of them the look of its menu button (`map-button` in
   * +page.svelte); what is MapLibre's own is fitted here: zoom in and zoom out make one capsule of
   * two halves, and the icons are 20px masks made from Lucide icons.
   *
   * Each selector starts with `.map-wrap` and the corner so that it beats MapLibre's own rules,
   * which go up to five classes for the location button's states.
   */

  /* MapLibre keeps translate(0) on every control. It would make the page's controls the box that a
     fixed pane in them is placed in, instead of the window. */
  .map-wrap :global(.maplibregl-ctrl-bottom-right .page-controls) {
    transform: none;
  }

  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group) {
    display: flex;
    flex-direction: column;
    gap: 10px;
    border-radius: 0;
    background: none;
    box-shadow: none;
  }

  /* One capsule: zoom out pulls up under zoom in, so that their edges make a single 1px line. */
  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group button.maplibregl-ctrl-zoom-in) {
    border-radius: 18px 18px 0 0;
  }

  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group button.maplibregl-ctrl-zoom-out) {
    margin-top: -11px;
    border-radius: 0 0 18px 18px;
  }

  /* MapLibre draws its icons as background images in fixed colors; these are masks over the
     button's text color instead. MapLibre picks the location button's image per state with up to
     five classes, hence the !important. Forced colors keep the mask: the color is the system's. */
  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group .maplibregl-ctrl-icon) {
    background-color: currentColor;
    background-image: none !important;
    mask: url("lucide-static/icons/locate-fixed.svg") center / 20px no-repeat;
    forced-color-adjust: none;
  }

  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-zoom-in .maplibregl-ctrl-icon) {
    mask-image: url("lucide-static/icons/plus.svg");
  }

  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-zoom-out .maplibregl-ctrl-icon) {
    mask-image: url("lucide-static/icons/minus.svg");
  }

  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-compass .maplibregl-ctrl-icon) {
    background-color: transparent;
    background-image: linear-gradient(
      var(--color-red-600, oklch(57.7% 0.245 27.325)) 50%,
      var(--color-gray-300) 50%
    ) !important;
    mask-image: url("../lib/icons/compass-needle.svg");
  }

  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-compass) {
    transition:
      opacity 0.2s,
      visibility 0.2s;
  }

  .map-wrap.north-up :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-compass) {
    visibility: hidden;
    opacity: 0;
  }

  .map-wrap :global(.maplibregl-ctrl-attrib-button) {
    background-image: none;
    color: var(--color-gray-600);
  }

  .map-wrap :global(.maplibregl-ctrl-attrib-button::before) {
    content: "";
    position: absolute;
    inset: 0;
    background-color: currentColor;
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' fill-rule='evenodd' viewBox='0 0 20 20'%3E%3Cpath d='M4 10a6 6 0 1 0 12 0 6 6 0 1 0-12 0m5-3a1 1 0 1 0 2 0 1 1 0 1 0-2 0m0 3a1 1 0 1 1 2 0v3a1 1 0 1 1-2 0'/%3E%3C/svg%3E")
      center / 24px no-repeat;
  }

  /* The map no longer follows the location: no dot. */
  .map-wrap :global(.maplibregl-ctrl-bottom-right .maplibregl-ctrl-group .maplibregl-ctrl-geolocate-background) {
    color: var(--color-indigo-600);
  }

  .map-wrap
    :global(
      .maplibregl-ctrl-bottom-right
        :is(.maplibregl-ctrl-geolocate-background, .maplibregl-ctrl-geolocate-background-error)
        .maplibregl-ctrl-icon
    ) {
    mask-image: url("lucide-static/icons/locate.svg");
  }

  .map-wrap
    :global(
      .maplibregl-ctrl-bottom-right
        .maplibregl-ctrl-group
        :is(.maplibregl-ctrl-geolocate-active-error, .maplibregl-ctrl-geolocate-background-error)
    ) {
    color: var(--color-red-600, oklch(57.7% 0.245 27.325));
  }
</style>
