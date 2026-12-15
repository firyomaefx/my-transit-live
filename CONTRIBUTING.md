# Contributing to my-transit-live

Thank you for helping make Malaysian public transport data easier to use. Open an
issue before a large change; small documentation, fixture and registry fixes are
welcome as pull requests.

## Ground rules

- Be respectful and evidence-led. Never present an unverified route, bbox, arrival
  or punctuality claim as fact.
- Do not modify core protobuf decoding or arrival interpolation to fit one test.
  Add a deterministic fixture or synthetic trajectory that demonstrates the bug.
- Never bypass upstream rate limits or commit credentials. Public vehicle feeds
  contain public data; do not add personal information.
- Data contributions are CC BY 4.0; code contributions are MIT. By contributing you
  confirm you have the right to submit the material.

## Good first contributions

1. **Add or update a city/service in `config/feeds.json`.** Include official docs,
   mode, city/region, endpoints, `static_only` if applicable and a reviewed bbox
   with provenance. Do not claim live support from a static-only endpoint.
2. **Refine a provisional bounding box.** Proposed changes need a source (stop
   extents or documented service area), a short rationale and a test coordinate
   just inside/outside. Large rectangular envelopes are provisional hygiene, not
   authoritative coverage maps.
3. **Improve a city view or accessibility** in `web/` without importing core
   decoding into presentation code. Include keyboard/list fallback and responsive
   checks.
4. **Improve docs or examples** while keeping the coverage and sampling caveats.

Architecture, canonical schemas, analytics thresholds and release workflows are
owned by maintainers and require focused review. API changes need a schema version
decision and cross-language fixtures.

## Local checks

```bash
# Python SDK (from packages/python)
../../.venv/Scripts/python.exe -m pytest --cov=my_transit_live --cov-fail-under=95

# Pipeline (from repository root; install pipeline extra first)
.venv/Scripts/python.exe -m pytest pipeline/tests -q

# TypeScript
npm --prefix packages/typescript ci
npm --prefix packages/typescript test
npm --prefix packages/typescript run build

# Web
npm --prefix web ci
npm --prefix web test
npm --prefix web run build
```

Use the platform-equivalent `.venv/bin/python` path on macOS/Linux and `python`
inside a virtual environment. Do not regenerate golden fixtures to make failing
parity tests pass unless the contract change is intentional and reviewed.

## Pull requests

- Keep a pull request focused; describe what changed, how you verified it and any
  limitations.
- Add a regression test for a behavior change. Update methodology/docs for metric
  or contract changes.
- Do not hand-edit generated `data` branch files or historical summaries.
- Passing CI and a maintainer review are required before merging to `main`.
  The `data` branch accepts automated publication only.
- Maintainers will not merge unsupported public claims, fabricated performance
  results or changes that weaken privacy, attribution or rate-limit safeguards.
