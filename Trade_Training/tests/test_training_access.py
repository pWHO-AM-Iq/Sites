import json

import pytest

from scripts import local_api
from scripts.training_access import AccessError, local_training_access, position_horizon, training_access


def test_free_plan_cannot_be_replaced_by_request_fields(monkeypatch, tmp_path):
    monkeypatch.delenv("TRADE_TRAINING_PLAN", raising=False)
    service = local_api.LocalData(tmp_path, tmp_path / "index")
    assert service.access["subscription"] == "free"
    assert position_horizon({"purpose": "position", "horizon": 100}, service.access) == 100
    for operation in (service.eligible, service.random):
        with pytest.raises(AccessError, match="fixed"):
            operation({"purpose": "position", "horizon": 101})
        for controls in ({"plan": "paid"}, {"subscription": "paid"}, {"paidMaxBars": 5000}):
            with pytest.raises(AccessError) as failure:
                operation({"purpose": "position", "horizon": 100, **controls})
            assert failure.value.code == "operator_controls_forbidden"
    assert position_horizon({"horizon": 4}, service.access) is None


def test_paid_depends_on_process_environment_and_validates_integer_bounds(monkeypatch):
    monkeypatch.setenv("TRADE_TRAINING_PLAN", "paid")
    plan = local_training_access()
    assert plan["subscription"] == "paid"
    for horizon in (1, 100, 500):
        assert position_horizon({"purpose": "position", "horizon": horizon}, plan) == horizon
    for horizon in (True, "100", 1.5, None, 0, 501):
        with pytest.raises(AccessError) as failure:
            position_horizon({"purpose": "position", "horizon": horizon}, plan)
        assert failure.value.code == "position_horizon_not_allowed"
    monkeypatch.setenv("TRADE_TRAINING_PLAN", "administrator")
    with pytest.raises(ValueError, match="free or paid"):
        local_training_access()


def test_operator_can_change_fixed_and_paid_cap_up_to_technical_ceiling(tmp_path):
    path = tmp_path / "access.json"
    path.write_text(json.dumps({"position": {"freeBars": 125, "paidMaxBars": 5000, "technicalMaxBars": 5000}}))
    free = training_access("free", config=path)
    assert position_horizon({"purpose": "position", "horizon": 125}, free) == 125
    with pytest.raises(AccessError):
        position_horizon({"purpose": "position", "horizon": 100}, free)
    paid = training_access("paid", config=path)
    assert position_horizon({"purpose": "position", "horizon": 5000}, paid) == 5000
    path.write_text(json.dumps({"position": {"freeBars": 125, "paidMaxBars": 5001, "technicalMaxBars": 5001}}))
    with pytest.raises(ValueError, match="Invalid operator"):
        training_access("paid", config=path)
