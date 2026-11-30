"""Operator policy used by the private loopback adapter."""
import json
import os
from pathlib import Path

CONFIG = Path(__file__).resolve().parent.parent / "configs" / "training-access.json"
ABSOLUTE_MAX_BARS = 5000
MODES = ("direction", "position")
CLIENT_CONTROLS = {"subscription", "plan", "access", "position", "entitlement", "positionBars",
                   "freeBars", "paidMaxBars", "technicalMaxBars"}


class AccessError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def training_access(subscription, *, config=CONFIG):
    if subscription not in ("free", "paid"):
        raise ValueError("TRADE_TRAINING_PLAN must be free or paid")
    with Path(config).open(encoding="utf-8") as stream:
        value = json.load(stream)["position"]
    limits = {key: value[key] for key in ("freeBars", "paidMaxBars", "technicalMaxBars")}
    if (any(type(limit) is not int for limit in limits.values()) or
            not 1 <= limits["freeBars"] <= limits["paidMaxBars"] <= limits["technicalMaxBars"] <= ABSOLUTE_MAX_BARS):
        raise ValueError("Invalid operator position limits")
    return {"subscription": subscription, "modes": MODES, "position": limits}


def local_training_access():
    return training_access(os.environ.get("TRADE_TRAINING_PLAN", "free"))


def position_horizon(payload, access):
    """Validate any explicitly identified position operation under server-owned policy."""
    if CLIENT_CONTROLS.intersection(payload):
        raise AccessError("operator_controls_forbidden", "Position access controls are operator-managed.")
    purpose = payload.get("purpose")
    if purpose not in (None, "direction", "position"):
        raise AccessError("invalid_request", "Unexpected training request purpose.")
    if purpose != "position":
        return None
    horizon = payload.get("horizon")
    limits = access["position"]
    if type(horizon) is not int:
        raise AccessError("position_horizon_not_allowed", "Position horizon must be a whole number.")
    if access["subscription"] == "free" and horizon != limits["freeBars"]:
        raise AccessError("position_horizon_not_allowed", "The free position horizon is fixed by the operator.")
    if access["subscription"] == "paid" and not 1 <= horizon <= limits["paidMaxBars"]:
        raise AccessError("position_horizon_not_allowed", "Position horizon exceeds the operator limits.")
    return horizon
