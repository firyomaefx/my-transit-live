import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_SERVICE_ID,
  getServiceById,
  services,
  type ServiceConfig,
} from "./config/feeds";
import { Footer } from "./components/Footer";
import { Header } from "./components/Header";
import { Hero } from "./components/Hero";
import { Scorecard } from "./components/Scorecard";
import { MobileServicePicker, ServiceIndex } from "./components/ServicePicker";
import { ServiceBoard } from "./components/ServiceBoard";
import { formatInterval } from "./lib/formatting";
import { refreshIntervalMs } from "./lib/settings";

function readInitialService(): ServiceConfig {
  try {
    const requested = new URLSearchParams(window.location.search).get("service");
    return getServiceById(requested) ?? getServiceById(DEFAULT_SERVICE_ID) ?? services[0];
  } catch {
    return getServiceById(DEFAULT_SERVICE_ID) ?? services[0];
  }
}

function writeServiceToUrl(id: string): void {
  try {
    const url = new URL(window.location.href);
    if (id === DEFAULT_SERVICE_ID) {
      url.searchParams.delete("service");
    } else {
      url.searchParams.set("service", id);
    }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    // URL syncing is a convenience; selection still works if history is unavailable.
  }
}

export default function App() {
  const [service, setService] = useState<ServiceConfig>(readInitialService);

  const selectService = useCallback((id: string, options?: { scroll?: boolean }) => {
    const next = getServiceById(id);
    if (!next) return;
    setService((current) => (current.id === next.id ? current : next));
    writeServiceToUrl(next.id);

    if (options?.scroll) {
      window.requestAnimationFrame(() => {
        const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        document.getElementById("board-anchor")?.scrollIntoView({
          behavior: reduceMotion ? "auto" : "smooth",
          block: "start",
        });
      });
    }
  }, []);

  // Scroll-entry reveal for major blocks. Transform/opacity only; disabled by prefers-reduced-motion CSS.
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      document.querySelectorAll<HTMLElement>("[data-reveal]").forEach((node) => node.classList.add("is-visible"));
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "0px 0px -7% 0px", threshold: 0.08 },
    );
    document.querySelectorAll<HTMLElement>("[data-reveal]").forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, []);

  return (
    <div className="app" id="top">
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>
      <div className="grain" aria-hidden="true" />
      <div className="wrap">
        <Header />
        <main id="main-content" tabIndex={-1}>
          <Hero />

          <section className="section live-section" id="live-board" aria-labelledby="live-title">
            <div className="section-head" data-reveal>
              <div>
                <p className="eyebrow">
                  <span className="eyebrow-index">01</span> Live board
                </p>
                <h2 id="live-title" className="section-title">
                  Pick a service. <em>Watch it move.</em>
                </h2>
              </div>
              <p className="section-intro">
                Only the service you choose is requested, straight from data.gov.my. One quiet timer refreshes the board
                every {formatInterval(refreshIntervalMs)}, and every position is checked for freshness and location
                before it counts.
              </p>
            </div>

            <div className="mobile-picker-slot">
              <MobileServicePicker selectedId={service.id} onSelect={selectService} />
            </div>

            <div className="workbench">
              <ServiceIndex selectedId={service.id} onSelect={selectService} />
              <div className="board-column" id="board-anchor">
                <ServiceBoard key={service.id} service={service} onSelectService={selectService} />
              </div>
            </div>
          </section>

          <Scorecard />
        </main>
      </div>
      <Footer />
    </div>
  );
}
