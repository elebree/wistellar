import { Marker, type LngLatLike, type Map } from "maplibre-gl";
import "./tap-marker.css";

/** Where the marked network's details are: still on their way, or showing in the panel. */
export type TapState = "loading" | "shown";

/** How long the mark takes to fade when it goes, as `tap-leave` in tap-marker.css. */
const leaveMs = 200;

/**
 * The mark on the network last tapped. The details come from the server, which can take a while on
 * a poor connection, so the mark answers the tap at once, then shows that the details are loading,
 * and stays while they show. tap-marker.css draws and moves it.
 */
export class TapMarker {
  readonly #marker: Marker;

  constructor(map: Map, position: LngLatLike, color: string) {
    const element = document.createElement("div");
    element.className = "tap-marker";
    // Only a picture of the tap: the details panel is what tells assistive technology about it.
    element.setAttribute("aria-hidden", "true");
    element.style.setProperty("--tap-color", color);
    element.innerHTML =
      '<div class="tap"><i class="burst"></i><i class="waves"><i class="wave"></i><i class="wave"></i></i>' +
      '<i class="dot"></i></div>';
    // Placed to the subpixel, as the network's dot is drawn, so that the mark sits right on it.
    this.#marker = new Marker({ element, subpixelPositioning: true }).setLngLat(position).addTo(map);
  }

  set state(state: TapState) {
    this.#marker.getElement().dataset.state = state;
  }

  /** Fades the mark out, then takes it off the map. */
  remove() {
    this.#marker.getElement().classList.add("leaving");
    setTimeout(() => this.#marker.remove(), leaveMs);
  }
}
