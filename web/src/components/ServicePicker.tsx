import { useState } from "react";
import {
  groupedServices,
  isLiveService,
  modeLabel,
  serviceDisplayName,
  services,
  type ServiceConfig,
} from "../config/feeds";
import { BusIcon, ChevronDownIcon, RailIcon } from "./Icons";

interface ServicePickerProps {
  selectedId: string;
  onSelect: (id: string, options?: { scroll?: boolean }) => void;
}

function ServiceGlyph({ service, small = false }: { service: ServiceConfig; small?: boolean }) {
  const isRail = service.mode.toUpperCase() === "RAIL";
  return (
    <span className={`service-glyph ${isRail ? "is-rail" : "is-bus"} ${small ? "is-small" : ""}`} aria-hidden="true">
      {isRail ? <RailIcon size={small ? 17 : 19} /> : <BusIcon size={small ? 17 : 19} />}
    </span>
  );
}

export function ServiceIndex({ selectedId, onSelect }: ServicePickerProps) {
  const groups = groupedServices(services);
  return (
    <aside className="service-index" aria-labelledby="index-title">
      <div className="service-index-shell">
        <div className="service-index-core">
          <div className="index-head">
            <p className="eyebrow-mini">Network index</p>
            <h3 id="index-title" className="index-title">
              Choose a service
            </h3>
            <p className="index-sub">14 services · 13 publishing live positions</p>
          </div>
          <div className="index-groups">
            {groups.map((group) => (
              <div className="index-group" key={group.title}>
                <p className="index-group-title">{group.title}</p>
                <ul className="index-list">
                  {group.services.map((service) => {
                    const live = isLiveService(service);
                    const selected = service.id === selectedId;
                    return (
                      <li key={service.id}>
                        <button
                          type="button"
                          className={`service-item ${selected ? "is-active" : ""}`}
                          aria-pressed={selected}
                          onClick={() => onSelect(service.id)}
                        >
                          <ServiceGlyph service={service} />
                          <span className="service-item-copy">
                            <span className="service-item-name">{serviceDisplayName(service)}</span>
                            <span className="service-item-city">
                              {service.city} · {modeLabel(service.mode)}
                            </span>
                          </span>
                          <span className={`service-item-state ${live ? "is-live" : "is-static"}`}>
                            <span className="service-state-dot" aria-hidden="true" />
                            {live ? "Live" : "Schedules"}
                            {!live && <span className="sr-only"> only, no live positions</span>}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
          <div className="index-legend" aria-hidden="true">
            <span>
              <span className="legend-dot legend-dot--live" /> Live positions
            </span>
            <span>
              <span className="legend-dot legend-dot--static" /> Schedules only
            </span>
          </div>
        </div>
      </div>
    </aside>
  );
}

export function MobileServicePicker({ selectedId, onSelect }: ServicePickerProps) {
  const [focused, setFocused] = useState(false);
  return (
    <div className={`mobile-picker ${focused ? "is-focused" : ""}`}>
      <label htmlFor="mobile-service-select" className="mobile-picker-label">
        <span className="eyebrow-mini">Network index</span>
        <span className="mobile-picker-title">Choose a service</span>
      </label>
      <div className="mobile-select-wrap">
        <ServiceGlyph service={services.find((service) => service.id === selectedId) ?? services[0]} small />
        <select
          id="mobile-service-select"
          className="mobile-select"
          value={selectedId}
          onChange={(event) => onSelect(event.target.value, { scroll: true })}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        >
          {services.map((service) => (
            <option key={service.id} value={service.id}>
              {serviceDisplayName(service)} — {service.city}
              {isLiveService(service) ? "" : " (schedules only)"}
            </option>
          ))}
        </select>
        <span className="mobile-select-chevron" aria-hidden="true">
          <ChevronDownIcon size={18} />
        </span>
      </div>
      <p className="mobile-picker-meta">
        {services.length} services · 13 with live positions · 1 schedules only
      </p>
    </div>
  );
}
