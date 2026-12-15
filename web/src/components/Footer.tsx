import { feedsConfig } from "../config/feeds";
import { Brand } from "./Brand";
import { ExternalIcon } from "./Icons";

export function Footer() {
  const { source } = feedsConfig;
  return (
    <footer className="site-footer" aria-labelledby="footer-title">
      <div className="footer-inner">
        <div className="footer-top">
          <div className="footer-brand-col">
            <Brand tone="paper" />
            <p className="footer-statement" id="footer-title">
              Open data, <em>read plainly.</em>
            </p>
            <p className="footer-blurb">
              A static, no-account window into Malaysia&rsquo;s public transit feeds. What the operators report is what
              you see — with the uncertainty left visible.
            </p>
          </div>
          <div className="footer-cols">
            <div className="footer-col">
              <p className="footer-heading">Source</p>
              <p>{source.name}</p>
              <a href={source.documentation} target="_blank" rel="noopener noreferrer" className="footer-link">
                GTFS-Realtime documentation
                <ExternalIcon size={14} />
              </a>
              <p className="footer-small">
                {source.licence} · {source.attribution}
              </p>
            </div>
            <div className="footer-col">
              <p className="footer-heading">Good to know</p>
              <p>
                Vehicle positions are operator-reported and may be delayed or inaccurate. Boundary checks use provisional
                service-area envelopes from the public feed registry. This is not a journey planner.
              </p>
            </div>
            <div className="footer-col">
              <p className="footer-heading">Private by default</p>
              <p>
                No accounts, no tracking, no API keys. Feeds are fetched and decoded directly in your browser; nothing
                you view here is stored on a server by this app.
              </p>
            </div>
          </div>
        </div>
        <div className="footer-base">
          <span>MyTransit Live · {new Date().getFullYear()}</span>
          <span className="footer-base-mid">Built for clearer transit data</span>
          <a href="#top" className="footer-top-link">
            Back to top ↑
          </a>
        </div>
      </div>
    </footer>
  );
}
