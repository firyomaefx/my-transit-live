import {
  describeVehicle,
  flagLabel,
  formatBearing,
  formatClock,
  formatCoordinates,
  formatDateTime,
  formatRelative,
  formatSpeed,
  pluralize,
} from "../lib/formatting";
import type { VehicleObservation } from "../lib/types";
import { CompassIcon, RouteIcon } from "./Icons";

interface VehicleListProps {
  vehicles: VehicleObservation[];
  nowMs: number;
}

function VehicleCard({ vehicle, nowMs }: { vehicle: VehicleObservation; nowMs: number }) {
  const status = describeVehicle(vehicle);
  const id = vehicle.vehicle_id;
  const label = vehicle.vehicle_label;
  const title = label ?? (id ? `Vehicle ${id}` : "Unidentified vehicle");
  const idText = id ? (label ? `Vehicle ID ${id}` : "No label supplied") : "No vehicle ID supplied";
  const route = vehicle.route_id ?? vehicle.raw_route_id;
  const hasTimestamp = vehicle.vehicle_timestamp !== null;
  const reportedIso = hasTimestamp ? new Date(vehicle.vehicle_timestamp! * 1000).toISOString() : undefined;

  return (
    <li className={`vehicle-card vehicle-card--${status.tone}`}>
      <div className="vehicle-card-head">
        <div className="vehicle-identity">
          <span className="vehicle-dot" aria-hidden="true" />
          <div className="vehicle-identity-copy">
            <div className="vehicle-name-row">
              <h4 className="vehicle-name">{title}</h4>
              <span className={`status-badge status-badge--${status.tone}`}>{status.label}</span>
            </div>
            <p className="vehicle-meta">
              <span>{idText}</span>
              {vehicle.raw_trip_id && (
                <>
                  <span className="meta-dot" aria-hidden="true" />
                  <span className="vehicle-trip" title={`Raw trip ID: ${vehicle.raw_trip_id}`}>
                    Trip {vehicle.raw_trip_id}
                  </span>
                </>
              )}
            </p>
          </div>
        </div>
        <div className="vehicle-reported">
          <span className="fact-label">Reported</span>
          {hasTimestamp ? (
            <>
              <time
                className="vehicle-reported-rel"
                dateTime={reportedIso}
                title={formatDateTime(vehicle.vehicle_timestamp)}
              >
                {formatRelative(vehicle.vehicle_timestamp, nowMs)}
              </time>
              <span className="vehicle-reported-clock">{formatClock(vehicle.vehicle_timestamp, { seconds: true })}</span>
            </>
          ) : (
            <>
              <span className="vehicle-reported-rel">No timestamp</span>
              <span className="vehicle-reported-clock">Not reported</span>
            </>
          )}
        </div>
      </div>

      <dl className="vehicle-facts">
        <div className="vehicle-fact vehicle-fact--position">
          <dt>
            <CompassIcon size={14} />
            Position
          </dt>
          <dd>{formatCoordinates(vehicle.lat, vehicle.lon)}</dd>
        </div>
        <div className="vehicle-fact">
          <dt>
            <RouteIcon size={14} />
            Route
          </dt>
          <dd>
            {route ? (
              <span className="route-pill">{route}</span>
            ) : (
              <span className="fact-empty" aria-label="Not supplied">
                Not supplied
              </span>
            )}
          </dd>
        </div>
        <div className="vehicle-fact">
          <dt>Bearing</dt>
          <dd>
            {vehicle.bearing !== null ? (
              formatBearing(vehicle.bearing)
            ) : (
              <span className="fact-empty" aria-label="Not reported">
                —
              </span>
            )}
          </dd>
        </div>
        <div className="vehicle-fact">
          <dt>Speed</dt>
          <dd>
            {vehicle.speed !== null ? (
              formatSpeed(vehicle.speed)
            ) : (
              <span className="fact-empty" aria-label="Not reported">
                —
              </span>
            )}
          </dd>
        </div>
      </dl>

      {vehicle.quality_flags.length > 0 && (
        <ul className="flag-list" aria-label="Quality flags">
          {vehicle.quality_flags.map((flag) => (
            <li key={flag} className="flag-chip">
              {flagLabel(flag)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function VehicleList({ vehicles, nowMs }: VehicleListProps) {
  return (
    <div className="roster">
      <div className="roster-head">
        <div>
          <p className="eyebrow-mini">Vehicle roster</p>
          <h3 className="roster-title">
            {vehicles.length === 0 ? "Nothing on the road in this snapshot" : pluralize(vehicles.length, "vehicle")}
          </h3>
        </div>
        <p className="roster-note">Exactly as reported by the operator. Quality flags are calculated in your browser.</p>
      </div>

      {vehicles.length === 0 ? (
        <div className="roster-empty">
          <span className="roster-empty-mark" aria-hidden="true">
            <svg viewBox="0 0 120 72" fill="none" width="140" height="84">
              <path d="M8 52c22-14 38-4 54-17S90 12 112 22" stroke="#b9c3b7" strokeWidth="2" strokeDasharray="3 7" strokeLinecap="round" />
              <circle cx="30" cy="45" r="5" fill="#e4decf" />
              <circle cx="66" cy="32" r="7" fill="#e4decf" />
              <circle cx="98" cy="22" r="4" fill="#e4decf" />
            </svg>
          </span>
          <h4>The feed decoded cleanly, but reported no vehicle positions.</h4>
          <p>
            Nothing is being filled in for you. This board will check the feed again automatically and show vehicles
            here as soon as the operator reports them.
          </p>
        </div>
      ) : (
        <ul className="vehicle-list">
          {vehicles.map((vehicle) => (
            <VehicleCard key={vehicle.uid} vehicle={vehicle} nowMs={nowMs} />
          ))}
        </ul>
      )}
    </div>
  );
}
