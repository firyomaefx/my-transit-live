import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre v6 discovers its worker relative to its own module URL, which breaks
// once a bundler hashes/splits the module. Let Vite emit the worker as a
// base-aware asset and point MapLibre at it before creating any map.
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import { memo, useEffect, useRef, useState } from "react";
import type { ServiceConfig } from "../config/feeds";
import {
  describeVehicle,
  formatClock,
  formatCoordinates,
  formatRelative,
  pluralize,
} from "../lib/formatting";
import type { VehicleObservation } from "../lib/types";

type MapLibreModule = typeof import("maplibre-gl");

interface MapViewProps {
  service: ServiceConfig;
  vehicles: VehicleObservation[];
  styleUrl: string;
  isFeedLoading: boolean;
  onFailure: (reason: string) => void;
}

const STYLE_LOAD_TIMEOUT_MS = 15_000;

function vehicleTitle(vehicle: VehicleObservation): string {
  return vehicle.vehicle_label ?? (vehicle.vehicle_id ? `Vehicle ${vehicle.vehicle_id}` : "Unidentified vehicle");
}

function buildPopupContent(vehicle: VehicleObservation): HTMLElement {
  const status = describeVehicle(vehicle);
  const root = document.createElement("div");
  root.className = "vehicle-popup";

  const eyebrow = document.createElement("p");
  eyebrow.className = `vehicle-popup-status vehicle-popup-status--${status.tone}`;
  eyebrow.textContent = status.label;

  const title = document.createElement("p");
  title.className = "vehicle-popup-title";
  title.textContent = vehicleTitle(vehicle);

  const rows = document.createElement("dl");
  rows.className = "vehicle-popup-facts";
  const addRow = (label: string, value: string): void => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    term.textContent = label;
    const definition = document.createElement("dd");
    definition.textContent = value;
    row.append(term, definition);
    rows.append(row);
  };

  addRow("Vehicle ID", vehicle.vehicle_id ?? "Not supplied");
  addRow("Route", vehicle.route_id ?? vehicle.raw_route_id ?? "Not supplied");
  addRow("Position", formatCoordinates(vehicle.lat, vehicle.lon));
  addRow(
    "Reported",
    vehicle.vehicle_timestamp !== null
      ? `${formatRelative(vehicle.vehicle_timestamp, Date.now())} · ${formatClock(vehicle.vehicle_timestamp, { seconds: true })}`
      : "No timestamp",
  );
  if (status.flags.length > 0) addRow("Flags", status.flags.join(" · "));

  const foot = document.createElement("p");
  foot.className = "vehicle-popup-foot";
  foot.textContent = `Feed: ${vehicle.endpoint_id}`;

  root.append(eyebrow, title, rows, foot);
  return root;
}

function MapViewComponent({ service, vehicles, styleUrl, isFeedLoading, onFailure }: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import("maplibre-gl").Map | null>(null);
  const libRef = useRef<MapLibreModule | null>(null);
  const markersRef = useRef<import("maplibre-gl").Marker[]>([]);
  const popupRef = useRef<import("maplibre-gl").Popup | null>(null);
  const fittedRef = useRef(false);
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");

  // 1. Lazily import MapLibre and create the map once per mount.
  useEffect(() => {
    let cancelled = false;
    let failed = false;
    let loaded = false;
    let map: import("maplibre-gl").Map | null = null;
    let failureTimer: number | null = null;

    const fail = (reason: string): void => {
      if (cancelled || failed) return;
      failed = true;
      if (failureTimer !== null) {
        window.clearTimeout(failureTimer);
        failureTimer = null;
      }
      setPhase("failed");
      onFailure(reason);
    };

    const start = async (): Promise<void> => {
      let maplibregl: MapLibreModule;
      try {
        const imported = await import("maplibre-gl");
        maplibregl =
          (imported as unknown as { default?: MapLibreModule }).default ?? (imported as unknown as MapLibreModule);
      } catch {
        fail("The map library couldn't be loaded. Check your connection and try again.");
        return;
      }
      if (cancelled || !containerRef.current) return;

      try {
        maplibregl.setWorkerUrl(maplibreWorkerUrl);
      } catch {
        // Older/newer compatible builds may not expose setWorkerUrl; map creation will
        // report a failure through its error event if the default worker cannot start.
      }
      libRef.current = maplibregl;
      const bbox = service.bbox;
      const centerLon = (bbox[0] + bbox[2]) / 2;
      const centerLat = (bbox[1] + bbox[3]) / 2;

      try {
        map = new maplibregl.Map({
          container: containerRef.current,
          style: styleUrl,
          center: [centerLon, centerLat],
          zoom: 9,
          attributionControl: { compact: true },
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
      } catch {
        fail("The map could not start in this browser. The vehicle roster has every position.");
        return;
      }
      mapRef.current = map;

      try {
        map.addControl(new maplibregl.NavigationControl({ showCompass: false, visualizePitch: false }), "top-right");
        map.addControl(new maplibregl.ScaleControl({ maxWidth: 110, unit: "metric" }), "bottom-right");
      } catch {
        // Controls are a convenience; the map and roster still work without them.
      }

      failureTimer = window.setTimeout(() => {
        if (!loaded) fail("The map style took too long to load. The vehicle roster has every position.");
      }, STYLE_LOAD_TIMEOUT_MS);

      map.on("load", () => {
        loaded = true;
        if (failureTimer !== null) {
          window.clearTimeout(failureTimer);
          failureTimer = null;
        }
        if (cancelled) return;
        setPhase("ready");
      });

      map.on("error", () => {
        // Errors before the style has loaded almost always mean the style URL or
        // network is unavailable, so fall back to the always-available list.
        if (!loaded) {
          fail("The map style or its tiles couldn't be loaded. The vehicle roster has every position.");
        }
      });
    };

    void start();

    return () => {
      cancelled = true;
      if (failureTimer !== null) window.clearTimeout(failureTimer);
      for (const marker of markersRef.current) marker.remove();
      markersRef.current = [];
      try {
        popupRef.current?.remove();
      } catch {
        // Popup may already be detached with the map.
      }
      popupRef.current = null;
      mapRef.current = null;
      libRef.current = null;
      try {
        map?.remove();
      } catch {
        // MapLibre can throw if the container was already removed during navigation.
      }
    };
  }, [service.bbox, service.id, styleUrl, onFailure]);

  // 2. Sync markers and popup with the current vehicle snapshot once the map is ready.
  useEffect(() => {
    const map = mapRef.current;
    const lib = libRef.current;
    if (phase !== "ready" || !map || !lib) return;

    for (const marker of markersRef.current) marker.remove();
    markersRef.current = [];
    try {
      popupRef.current?.remove();
    } catch {
      // Ignore an already-closed popup.
    }
    popupRef.current = null;

    for (const vehicle of vehicles) {
      const status = describeVehicle(vehicle);
      const element = document.createElement("button");
      element.type = "button";
      element.tabIndex = -1;
      element.setAttribute("aria-hidden", "true");
      element.className = `vehicle-marker vehicle-marker--${status.tone}`;
      element.title = `${vehicleTitle(vehicle)} · ${status.label}`;

      const halo = document.createElement("span");
      halo.className = "vehicle-marker-halo";
      const core = document.createElement("span");
      core.className = "vehicle-marker-core";
      element.append(halo, core);

      element.addEventListener("click", (event) => {
        event.stopPropagation();
        const activeMap = mapRef.current;
        if (!activeMap) return;
        try {
          popupRef.current?.remove();
        } catch {
          // Ignore.
        }
        popupRef.current = new lib.Popup({
          offset: 20,
          closeButton: true,
          maxWidth: "280px",
          className: "vehicle-popup-shell",
        })
          .setLngLat([vehicle.lon, vehicle.lat])
          .setDOMContent(buildPopupContent(vehicle))
          .addTo(activeMap);
      });

      try {
        const marker = new lib.Marker({ element, anchor: "center" })
          .setLngLat([vehicle.lon, vehicle.lat])
          .addTo(map);
        markersRef.current.push(marker);
      } catch {
        // A marker failing to attach should never take the whole board down.
      }
    }

    if (!isFeedLoading && !fittedRef.current) {
      fittedRef.current = true;
      const geoValid = vehicles.filter((vehicle) => vehicle.is_valid_geo);
      try {
        if (geoValid.length === 1) {
          map.jumpTo({ center: [geoValid[0].lon, geoValid[0].lat], zoom: 12.5 });
        } else if (geoValid.length > 1) {
          let minLon = Infinity;
          let minLat = Infinity;
          let maxLon = -Infinity;
          let maxLat = -Infinity;
          for (const vehicle of geoValid) {
            minLon = Math.min(minLon, vehicle.lon);
            minLat = Math.min(minLat, vehicle.lat);
            maxLon = Math.max(maxLon, vehicle.lon);
            maxLat = Math.max(maxLat, vehicle.lat);
          }
          map.fitBounds(
            [
              [minLon, minLat],
              [maxLon, maxLat],
            ],
            {
              padding: { top: 76, bottom: 76, left: 64, right: 64 },
              maxZoom: 13,
              duration: 650,
            },
          );
        } else {
          const [minLon, minLat, maxLon, maxLat] = service.bbox;
          map.fitBounds(
            [
              [minLon, minLat],
              [maxLon, maxLat],
            ],
            {
              padding: { top: 48, bottom: 48, left: 48, right: 48 },
              maxZoom: 10.5,
              duration: 0,
            },
          );
        }
      } catch {
        // Viewport fitting is cosmetic; keep the service-area center from initialization.
      }
    }
  }, [vehicles, phase, isFeedLoading, service.bbox]);

  const eligible = vehicles.filter((vehicle) => vehicle.is_eligible).length;

  return (
    <div
      className="map-frame"
      role="region"
      aria-label={`Interactive map of reported vehicle positions for ${service.name}. Every position is also listed in the vehicle roster.`}
      aria-busy={phase === "loading" || isFeedLoading}
    >
      <div ref={containerRef} className="map-canvas" />
      <p className="sr-only">
        The map is a visual companion to the vehicle roster. Use the List tab for a keyboard-accessible list of every
        vehicle and its quality flags.
      </p>

      {phase === "loading" && (
        <div className="map-loading" role="status">
          <div className="map-orbit" aria-hidden="true">
            <span className="map-orbit-ring map-orbit-ring--one" />
            <span className="map-orbit-ring map-orbit-ring--two" />
            <span className="map-orbit-core" />
          </div>
          <p className="map-loading-title">Raising the map…</p>
          <p className="map-loading-note">Loading MapLibre and the map style. The vehicle roster is only a tab away.</p>
        </div>
      )}

      {phase === "ready" && (
        <>
          <div className="map-chip" aria-hidden="true">
            <span className="map-chip-dot" />
            {vehicles.length > 0 ? (
              <>
                {pluralize(eligible, "vehicle")} in service
                <span className="map-chip-sep" /> {vehicles.length} reported
              </>
            ) : (
              "No positions reported"
            )}
          </div>
          {vehicles.length > 0 && (
            <div className="map-legend" aria-label="Map legend">
              <span className="map-legend-item">
                <span className="map-legend-dot map-legend-dot--live" aria-hidden="true" /> In service
              </span>
              <span className="map-legend-item">
                <span className="map-legend-dot map-legend-dot--warn" aria-hidden="true" /> Needs review
              </span>
              <span className="map-legend-item">
                <span className="map-legend-dot map-legend-dot--danger" aria-hidden="true" /> Out of bounds
              </span>
            </div>
          )}
          {isFeedLoading && vehicles.length === 0 && (
            <div className="map-overlay-card map-overlay-card--loading" role="status">
              <span className="mini-spinner" aria-hidden="true" />
              <div>
                <p className="map-overlay-title">Waiting for the first snapshot…</p>
                <p className="map-overlay-body">Fetching directly from data.gov.my.</p>
              </div>
            </div>
          )}
          {!isFeedLoading && vehicles.length === 0 && (
            <div className="map-overlay-card">
              <p className="map-overlay-title">No vehicle positions to plot — yet.</p>
              <p className="map-overlay-body">
                This feed decoded successfully but reported no vehicles. The board checks again automatically.
              </p>
            </div>
          )}
        </>
      )}

      {phase === "failed" && (
        <div className="map-loading" role="status">
          <p className="map-loading-title">Map unavailable</p>
          <p className="map-loading-note">Switching to the list view with every reported position…</p>
        </div>
      )}

    </div>
  );
}

export default memo(MapViewComponent);
