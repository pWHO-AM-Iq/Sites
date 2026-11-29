"""Synthetic regression for quality-aware sampling over missing periods."""
from pathlib import Path

import pytest

from scripts import local_api
from marketdata.query.sampling import Piece

MINUTE = 60 * 1_000_000
DAY = 1440 * MINUTE


def piece(path, first, length, source_offset=0):
    return Piece(path, source_offset, length, first, first + MINUTE,
                 first + (length - 1) * MINUTE, first + length * MINUTE)


def test_weekend_is_tolerated_but_large_unavailable_periods_split_runs(monkeypatch, tmp_path):
    a, b, c = (Path(name) for name in ("first", "second", "third"))
    pieces = {
        a: [piece(a, 0, 5)],
        b: [piece(b, 2 * DAY, 12)],
        c: [piece(c, 7 * DAY, 9)],
    }
    monkeypatch.setattr(local_api, "_pieces", lambda path, *_: pieces[path])
    monkeypatch.setattr(local_api, "_row_groups", lambda path: [pieces[path][-1].length])
    runs = local_api.ranges((a, b, c), "M1", tmp_path, tmp_path)
    assert [ends[-1] for _, ends in runs] == [17, 9]
    _, cumulative = local_api.eligible(
        (a, b, c), "M1", tmp_path, tmp_path, 4, 3, float("-inf"), float("inf")
    )
    # The samples are weighted by the number of eligible anchors, never by files.
    assert cumulative == [11, 14]


@pytest.mark.parametrize("frame", ["W1", "MN1"])
def test_wide_frame_missing_bucket_splits_runs(monkeypatch, tmp_path, frame):
    a, b = Path("a"), Path("b")
    pieces = {a: [piece(a, 0, 12)], b: [piece(b, MINUTE * 13, 12)]}
    monkeypatch.setattr(local_api, "_pieces", lambda path, *_: pieces[path])
    monkeypatch.setattr(local_api, "_row_groups", lambda _: [12])
    assert [ends[-1] for _, ends in local_api.ranges((a, b), frame, tmp_path, tmp_path)] == [12, 12]


def test_excluded_quality_row_breaks_consecutive_window(monkeypatch, tmp_path):
    path = Path("one.parquet")
    def source(_path, flags, *_args):
        assert {"large_price_jump", "conflicting_timestamp", "incomplete"} <= set(flags)
        assert "negative_price" not in flags
        return [piece(path, 0, 3), piece(path, 4 * MINUTE, 3, source_offset=4)]
    monkeypatch.setattr(local_api, "_pieces", source)
    _, cumulative = local_api.eligible(
        (path,), "M1", tmp_path, tmp_path, 3, 1, float("-inf"), float("inf")
    )
    assert cumulative == []


def test_negative_prices_are_eligible_but_major_gaps_erase_crossing_windows(tmp_path):
    import pyarrow as pa
    import pyarrow.parquet as pq

    path = tmp_path / "m1.parquet"
    opened = [i * MINUTE for i in range(20)]
    pq.write_table(pa.table({
        "timestamp_utc": pa.array(opened, type=pa.timestamp("us", tz="UTC")),
        "close_timestamp_utc": pa.array([t + MINUTE for t in opened], type=pa.timestamp("us", tz="UTC")),
        "open": [-37.0] * 20,
        "quality_flags": [["negative_price"]] * 20,
    }), path)
    args = (tuple([path]), "M1", tmp_path, tmp_path / "index", 3, 2)
    _, before = local_api.eligible(*args, 7 * MINUTE, 7 * MINUTE + 1)
    _, missing = local_api.eligible(*args, 7 * MINUTE, 7 * MINUTE + 1, ((6 * MINUTE, 8 * MINUTE),))
    _, after = local_api.eligible(*args, 12 * MINUTE, 12 * MINUTE + 1, ((6 * MINUTE, 8 * MINUTE),))
    assert before == [1] and missing == [] and after == [1]
