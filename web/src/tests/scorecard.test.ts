import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  hasScorecardEvidence,
  parseScorecard,
  ScorecardFormatError,
} from "../lib/scorecard";

const initialIndex = JSON.parse(
  readFileSync(new URL("../../public/data/index.json", import.meta.url), "utf8"),
) as unknown;

describe("parseScorecard", () => {
  it("reads the shipped initial index as honestly empty", () => {
    const view = parseScorecard(initialIndex);
    expect(view.status).toBe("empty");
    expect(view.generatedAt).toBeNull();
    expect(view.message).toBe("No verified scorecard has been published yet.");
    expect(view.services).toEqual([]);
    expect(view.measuredCount).toBe(0);
    expect(view.insufficientCount).toBe(0);
    expect(hasScorecardEvidence(view)).toBe(false);
  });

  it("presents measured services and formats metrics when evidence exists", () => {
    const view = parseScorecard({
      schema_version: "1.0.0",
      generated_at: "2026-02-01T00:00:00Z",
      status: "available",
      services: [
        {
          id: "rapid-bus-kl",
          status: "measured",
          observed_days: 14,
          metrics: [
            { id: "sampling_coverage", label: "Sampling coverage", value: 0.92, unit: "ratio" },
            { id: "matched_arrivals", value: 128, unit: "arrivals", display: "128 matched arrivals" },
            { id: "fresh_rate", value: 0.875, unit: "percent", display: undefined },
            { id: "p95_lateness", value: 74.5, unit: "seconds" },
          ],
        },
      ],
    });
    expect(view.status).toBe("available");
    expect(view.generatedAt).toBe("2026-02-01T00:00:00Z");
    expect(view.measuredCount).toBe(1);
    const service = view.services[0];
    expect(service.name).toBe("Rapid Bus Kl");
    expect(service.observedDays).toBe(14);
    expect(service.metrics.map((metric) => [metric.id, metric.display])).toEqual([
      ["sampling_coverage", "92%"],
      ["matched_arrivals", "128 matched arrivals"],
      ["fresh_rate", "87.5%"],
      ["p95_lateness", "74.5 s"],
    ]);
    expect(hasScorecardEvidence(view)).toBe(true);
  });

  it("keeps insufficient services unscored and reports partial overall status", () => {
    const view = parseScorecard({
      generated_at: "2026-02-01T00:00:00Z",
      status: "available",
      services: [
        {
          id: "ktmb",
          status: "measured",
          metrics: { sampling_coverage: 0.91, minimum_ewt_headways: 7 },
        },
        {
          id: "rapid-bus-penang",
          status: "insufficient",
          reason: "Sampling coverage below 90%.",
          metrics: [{ id: "fresh_rate", value: 0.7 }],
        },
      ],
    });
    expect(view.status).toBe("partial");
    expect(view.measuredCount).toBe(1);
    expect(view.insufficientCount).toBe(1);
    expect(view.services[1]).toMatchObject({
      id: "rapid-bus-penang",
      status: "insufficient",
      reason: "Sampling coverage below 90%.",
      metrics: [],
    });
    expect(view.services[0].metrics.map((metric) => metric.display)).toEqual(["91%", "7"]);
  });

  it("never promotes an empty or all-insufficient document to available", () => {
    const allInsufficient = parseScorecard({
      status: "available",
      services: [{ id: "ktmb", status: "insufficient", metrics: [] }],
    });
    expect(allInsufficient.status).toBe("insufficient");
    expect(allInsufficient.measuredCount).toBe(0);
    expect(hasScorecardEvidence(allInsufficient)).toBe(false);

    const emptyClaim = parseScorecard({ status: "available", services: [] });
    expect(emptyClaim.status).toBe("empty");

    const noEvidenceWithMetrics = parseScorecard({
      services: [{ id: "ktmb", metrics: [{ id: "fresh_rate", value: null }] }],
    });
    expect(noEvidenceWithMetrics.status).toBe("insufficient");
    expect(noEvidenceWithMetrics.measuredCount).toBe(0);
  });

  it("uses the supplied service-name lookup for known registry ids", () => {
    const view = parseScorecard(
      { services: [{ id: "ktmb", status: "measured", metrics: { sampling_coverage: 0.9 } }] },
      new Map([["ktmb", "KTMB"]]),
    );
    expect(view.services[0].name).toBe("KTMB");
  });

  it("rejects documents that are not scorecard-shaped", () => {
    expect(() => parseScorecard(null)).toThrow(ScorecardFormatError);
    expect(() => parseScorecard([])).toThrow(ScorecardFormatError);
    expect(() => parseScorecard({ services: "all of them" })).toThrow(ScorecardFormatError);
  });
});
