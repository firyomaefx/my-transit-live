import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import GtfsRealtimeBindings from "gtfs-realtime-bindings";

const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PACKAGE_ROOT = path.resolve(HERE, "..");
export const REPO_ROOT = path.resolve(PACKAGE_ROOT, "../..");
export const FIXTURES = path.join(REPO_ROOT, "tests", "fixtures");
export const CANONICAL_CONFIG = path.join(REPO_ROOT, "config", "feeds.json");
export const BUNDLED_CONFIG = path.join(PACKAGE_ROOT, "config", "feeds.json");

export const RAPID_URL =
  "https://api.data.gov.my/gtfs-realtime/vehicle-position/prasarana?category=rapid-bus-kl";
export const RAPID_BBOX = [101.2, 2.7, 102.0, 3.4] as const;

export function fixtureBytes(name: string): Uint8Array {
  return new Uint8Array(readFileSync(path.join(FIXTURES, name)));
}

export function rapidPayload(): Uint8Array {
  return fixtureBytes("rapid-bus-kl.vehicle.pb");
}

export function rapidExpected(): string {
  return readFileSync(path.join(FIXTURES, "rapid-bus-kl.expected.json"), "utf8");
}

export function rapidOptions(
  overrides: Record<string, unknown> = {},
): {
  feed_id: string;
  source_url: string;
  fetched_at: number;
  bbox: readonly [number, number, number, number];
} & Record<string, unknown> {
  return {
    feed_id: "rapid-bus-kl",
    source_url: RAPID_URL,
    fetched_at: 1_700_000_101,
    bbox: RAPID_BBOX,
    ...overrides,
  };
}

export interface TestPosition {
  latitude?: number;
  longitude?: number;
  bearing?: number;
  speed?: number;
}

export interface TestVehicle {
  id?: string;
  label?: string;
  tripId?: string;
  routeId?: string;
  position?: TestPosition;
  timestamp?: number;
}

export interface TestEntity {
  id: string;
  vehicle?: TestVehicle;
}

/** Encode a tiny deterministic GTFS-Realtime message for threshold tests. */
export function encodeFeed(entities: TestEntity[], headerTimestamp?: number): Uint8Array {
  const message = FeedMessage.create({
    header: {
      gtfsRealtimeVersion: "2.0",
      ...(headerTimestamp === undefined ? {} : { timestamp: headerTimestamp }),
    },
    entity: entities.map((entity) => {
      if (entity.vehicle === undefined) return { id: entity.id };
      const vehicle = entity.vehicle;
      const vehiclePayload: Record<string, unknown> = {};
      if (vehicle.id !== undefined || vehicle.label !== undefined) {
        vehiclePayload.vehicle = {
          ...(vehicle.id === undefined ? {} : { id: vehicle.id }),
          ...(vehicle.label === undefined ? {} : { label: vehicle.label }),
        };
      }
      if (vehicle.tripId !== undefined || vehicle.routeId !== undefined) {
        vehiclePayload.trip = {
          ...(vehicle.tripId === undefined ? {} : { tripId: vehicle.tripId }),
          ...(vehicle.routeId === undefined ? {} : { routeId: vehicle.routeId }),
        };
      }
      if (vehicle.position !== undefined) {
        vehiclePayload.position = vehicle.position;
      }
      if (vehicle.timestamp !== undefined) {
        vehiclePayload.timestamp = vehicle.timestamp;
      }
      return { id: entity.id, vehicle: vehiclePayload };
    }),
  } as unknown as Parameters<typeof FeedMessage.create>[0]);
  return FeedMessage.encode(message).finish();
}
