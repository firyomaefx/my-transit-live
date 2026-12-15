from __future__ import annotations

from pathlib import Path

import pytest


@pytest.fixture
def rapid_payload() -> bytes:
    fixtures = Path(__file__).resolve().parents[2] / "tests" / "fixtures"
    return (fixtures / "rapid-bus-kl.vehicle.pb").read_bytes()
