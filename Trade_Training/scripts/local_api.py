"""Read-only loopback adapter for the existing market-data snapshots."""
from bisect import bisect_right
from datetime import UTC, datetime
from functools import lru_cache
import gzip
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
from random import SystemRandom
import sys
from urllib.parse import parse_qs, urlsplit

APP = Path(__file__).resolve().parent.parent
MARKET = APP.parent / "market-data"
os.environ.setdefault("POLARS_MAX_THREADS", "2")
sys.path.insert(0, str(MARKET / "src"))

import duckdb
from marketdata.aggregation import bucket_bounds, frame_spec
from marketdata.query import Catalog, DEFAULT_FRAMES
from marketdata.query.sampling import EPOCH, MICROSECOND, _anchor, _lower_bound, _pieces, _row_groups
from marketdata.reporting import instrument

if __package__:
    from .training_access import AccessError, local_training_access, position_horizon
else:
    from training_access import AccessError, local_training_access, position_horizon

EXCLUDED = ("conflicting_timestamp", "incomplete", "large_price_jump")
FLAGS = (
    "incomplete", "missing_source_minutes", "partial_coverage", "gap_before", "calendar_unknown",
    "conflicting_timestamp", "large_price_jump", "negative_price", "duplicate_removed",
)
GAP = 4 * 86400 * 1_000_000
MAX_MINUTES = 100_000
MAX_REPLAY_SPAN = 100_000 * 60
RANDOM = SystemRandom()


class APIError(ValueError):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status = status
        self.code = code


def seconds(value):
    return int(value.timestamp())


def ts(value):
    if type(value) is not int or abs(value) > 4_200_000_000:
        raise ValueError("Expected integer UTC seconds")
    return datetime.fromtimestamp(value, UTC)


def whole(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"Expected integer from {low} through {high}")
    return value


def to_bar(row, *, cutoff=None):
    end = seconds(row["close_timestamp_utc"])
    flags = row["quality_flags"] or []
    partial = cutoff is not None and end > cutoff
    return {
        "t": seconds(row["timestamp_utc"]),
        "end": min(cutoff, end) if partial else end,
        "o": row["open"], "h": row["high"], "l": row["low"], "c": row["close"],
        "flags": sum(1 << bit for bit, name in enumerate(FLAGS) if name in flags),
        "count": row["source_bar_count"], "partial": partial,
    }


@lru_cache(maxsize=12)
def ranges(files, frame, root, index):
    """Reuse immutable parquet run offsets, joining across ordinary closures."""
    output = []
    pieces, ends = [], []
    tolerated_gap = 0 if frame in {"W1", "MN1"} else GAP
    for path in files:
        current = _pieces(path, EXCLUDED, root, index)
        if not current and pieces:
            output.append((pieces, ends))
            pieces, ends = [], []
        for piece in current:
            if pieces:
                previous = pieces[-1]
                # Positional holes within one file can be rejected-quality rows.
                previous_end = previous.row + previous.length
                omitted_rows = (previous_end != piece.row if previous.path == piece.path else
                                piece.row != 0 or previous_end != _row_groups(previous.path)[-1])
                gap = piece.first_open - previous.last_close
                # Across files, a large jump or overlap breaks a training interval.
                if omitted_rows or gap < 0 or gap > tolerated_gap:
                    output.append((pieces, ends))
                    pieces, ends = [], []
            pieces.append(piece)
            ends.append((ends[-1] if ends else 0) + piece.length)
    if pieces:
        output.append((pieces, ends))
    return output


@lru_cache(maxsize=16)
def eligible(files, frame, root, index, past, future, start, end, gaps=()):
    options, cumulative = [], []
    for pieces, ends in ranges(files, frame, root, index):
        low, high = past - 1, ends[-1] - future
        if low >= high:
            continue
        first, last = pieces[0].first_close, pieces[-1].last_close
        if first >= end or last < start:
            continue
        if first < start:
            low = _lower_bound(pieces, ends, low, high, start, True)
        if last >= end:
            high = _lower_bound(pieces, ends, low, high, end, True)
        spans = [(low, high)] if low < high else []
        for left, right in gaps:
            if not spans or left >= pieces[-1].last_close:
                break
            if right <= pieces[0].first_open:
                continue
            kept = []
            for a, b in spans:
                # An anchor is blocked iff its last closed bar is after left
                # and its first open is before right, both monotone by ordinal.
                reject_a = _lower_bound(pieces, ends, a + future, b + future, left + 1, True) - future
                reject_b = _lower_bound(pieces, ends, a - past + 1, b - past + 1, right, False) + past - 1
                if reject_a >= reject_b:
                    kept.append((a, b))
                else:
                    if a < reject_a:
                        kept.append((a, reject_a))
                    if reject_b < b:
                        kept.append((reject_b, b))
            spans = kept
        for a, b in spans:
            options.append((pieces, ends, a))
            cumulative.append((cumulative[-1] if cumulative else 0) + b - a)
    return options, cumulative


ASSETS = {"FX": "fx", "貴金属": "metals", "株価・通貨指数関連": "index", "原油関連": "oil"}


def presentation(symbol, frames):
    metadata = instrument(symbol)
    return {
        "symbol": symbol, "name": metadata["display_name"],
        "assetClass": ASSETS.get(metadata["asset_class"], "other"),
        "precision": None, "pip": metadata["pip_size"], "frames": frames,
    }


class SnapshotCatalog(Catalog):
    """Keep the existing Catalog queries pinned to one published version."""
    snapshots = None

    def _state(self, kind, symbol):
        if kind == "bars" and self.snapshots is not None:
            return self.snapshots.get(symbol, {})
        return super()._state(kind, symbol)


class LocalData:
    def __init__(self, data_root, index):
        self.catalog = SnapshotCatalog(data_root)
        self.index = Path(index)
        self.access = local_training_access()
        self.revision = None
        self.instruments = {}
        self.periods_by_series = {}

    def refresh(self):
        path = self.catalog.database_path
        if path is None or not path.is_file():
            raise APIError(503, "catalog_unavailable", "No existing market-data catalog")
        if path == self.revision:
            return
        frames = {symbol: {} for symbol in self.catalog.symbols()}
        with duckdb.connect(str(path), read_only=True, config={"threads": 1, "TimeZone": "UTC"}) as db:
            rows = db.execute("""
                SELECT symbol,timeframe,min(first_timestamp),max(last_timestamp),sum(row_count),
                    arg_max(path, last_timestamp)
                FROM partitions WHERE kind='bars' AND row_count>0
                GROUP BY symbol,timeframe ORDER BY symbol,timeframe
            """).fetchall()
            published = db.execute("""
                SELECT symbol, timeframe, period, path, first_timestamp, last_timestamp, row_count
                FROM partitions WHERE kind='bars' AND row_count>0
            """).fetchall()
        from marketdata.storage import read_state
        newest = {symbol: read_state(self.catalog.root, "bars", symbol) for symbol in frames}
        snapshots = {}
        periods = {}
        for symbol, frame, period, relative, first, last, count in published:
            latest = newest.get(symbol, {})
            snapshot = snapshots.setdefault(symbol, {
                "partitions": {}, "partition_quality": {}, "aggregate": latest.get("aggregate", {}),
            })
            snapshot["partitions"].setdefault(frame, {})[period] = relative
            spec = frame_spec(DEFAULT_FRAMES[frame])
            aggregate = latest.get("aggregate", {}).get(frame, {})
            _, close = bucket_bounds(last, spec, aggregate.get("offset_minutes", -300))
            periods.setdefault((symbol, frame), []).append({
                "start": seconds(first), "end": seconds(close), "rows": count,
            })
            if frame != "M1":
                continue
            quality = {"first_timestamp_utc": first.isoformat(), "last_timestamp_utc": last.isoformat()}
            if relative == latest.get("partitions", {}).get(frame, {}).get(period):
                quality.update(latest.get("partition_quality", {}).get(frame, {}).get(period, {}))
            snapshot["partition_quality"].setdefault(frame, {})[period] = quality
        import pyarrow.parquet as pq
        for symbol, frame, first, last, count, last_path in rows:
            meta = pq.read_metadata(self.catalog.root / last_path)
            last_group = meta.row_group(meta.num_row_groups - 1)
            column = next(last_group.column(i) for i in range(last_group.num_columns)
                          if last_group.column(i).path_in_schema == "close_timestamp_utc")
            end = column.statistics.max if column.statistics and column.statistics.has_min_max else last
            frames.setdefault(symbol, {})[frame] = {"start": seconds(first), "end": seconds(end), "rows": count}
        self.instruments = {symbol: presentation(symbol, item) for symbol, item in frames.items()}
        self.periods_by_series = {key: sorted(rows, key=lambda row: row["start"]) for key, rows in periods.items()}
        self.catalog.snapshots = snapshots
        self.revision = path

    @property
    def version(self):
        return self.revision.stem + "-training-v2"

    def checked(self, payload, *, version=False):
        symbol, frame = payload.get("symbol"), payload.get("frame", payload.get("base"))
        if not isinstance(symbol, str) or not isinstance(frame, str):
            raise ValueError("symbol and frame are required")
        if version and payload.get("version") != self.version:
            raise APIError(409, "version_changed", "Market data changed. Request a new question.")
        if frame not in self.instruments.get(symbol, {}).get("frames", {}):
            raise APIError(422, "series_unavailable", "No data for this instrument and timeframe.")
        return symbol, frame

    def span_has_coverage(self, symbol, first, end):
        """Reject missing source partitions and documented gaps over four days."""
        window_start = ts(first)
        window_end = ts(end)
        for (left, right) in self.gaps(symbol):
            if left >= window_end:
                break
            if right > window_start:
                return False
        return True

    @lru_cache(maxsize=128)
    def missing_files_and_gaps(self, symbol, version):
        state = self.catalog._state("bars", symbol)
        quality = state.get("partition_quality", {}).get("M1", {})
        periods = sorted(quality.items())
        previous_close = None
        result = []
        paths = []
        for _, item in periods:
            first, last = item.get("first_timestamp_utc"), item.get("last_timestamp_utc")
            if first is None or last is None:
                continue
            first, last = datetime.fromisoformat(first), datetime.fromisoformat(last)
            if previous_close is not None and (first - previous_close).total_seconds() > GAP / 1_000_000:
                result.append((previous_close, first))
            previous_close = last
            if item.get("longest_gap_seconds", 0) and item["longest_gap_seconds"] > GAP / 1_000_000:
                if item.get("gaps_path"):
                    paths.append(str(self.catalog.root / item["gaps_path"]))
        if paths:
            with duckdb.connect(config={"threads": 1, "TimeZone": "UTC"}) as db:
                result.extend(db.execute("""
                    SELECT start_utc, end_utc FROM read_parquet(?)
                    WHERE duration_seconds>?
                """, [paths, GAP / 1_000_000]).fetchall())
        return sorted(result)

    def gaps(self, symbol):
        return self.missing_files_and_gaps(symbol, self.version)

    def sample_options(self, payload):
        permitted = position_horizon(payload, self.access)
        symbol, frame = self.checked(payload)
        past = whole(payload.get("history"), 1, 5000) + whole(payload.get("warmup", 0), 0, 5000)
        future = permitted if permitted is not None else whole(payload.get("horizon"), 1, 500)
        start = ts(payload["start"]) if payload.get("start") is not None else None
        end = ts(payload["end"]) if payload.get("end") is not None else None
        if start and end and end <= start:
            raise ValueError("End must be after start")
        excluded = payload.get("exclude", [])
        if not isinstance(excluded, list) or len(excluded) > 1000 or any(not isinstance(x, str) or len(x) > 140 for x in excluded):
            raise ValueError("Invalid excluded question list")
        excluded = set(excluded)
        files = tuple(self.catalog.files(symbol, frame))
        options, cumulative = eligible(
            files, frame, self.catalog.root, self.index, past, future,
            (start - EPOCH) // MICROSECOND if start else float("-inf"),
            (end - EPOCH) // MICROSECOND if end else float("inf"),
            tuple(((left - EPOCH) // MICROSECOND, (right - EPOCH) // MICROSECOND)
                  for left, right in self.gaps(symbol)),
        )
        return symbol, frame, past, future, excluded, options, cumulative

    def eligible(self, payload):
        try:
            symbol, frame, _, _, excluded, options, cumulative = self.sample_options(payload)
        except APIError as exc:
            if exc.code == "series_unavailable":
                return False
            raise
        if not cumulative:
            return False
        if not excluded:
            return True
        for pick in range(min(cumulative[-1], len(excluded) + 1)):
            i = bisect_right(cumulative, pick)
            pieces, ends, low = options[i]
            at = _anchor(pieces, ends, low + pick - (cumulative[i - 1] if i else 0), True) // 1_000_000
            if f"{symbol}:{frame}:{at}" not in excluded:
                return True
        return False

    def random(self, payload):
        symbol, frame, past, future, excluded, options, cumulative = self.sample_options(payload)
        if cumulative:
            attempts = min(cumulative[-1], max(80, min(512, len(excluded) + 16)))
            for pick in RANDOM.sample(range(cumulative[-1]), attempts):
                i = bisect_right(cumulative, pick)
                pieces, ends, low = options[i]
                position = low + pick - (cumulative[i - 1] if i else 0)
                at = _anchor(pieces, ends, position, True) // 1_000_000
                qid = f"{symbol}:{frame}:{at}"
                if qid in excluded:
                    continue
                before = self.catalog.past(symbol, frame, ts(at), past)
                after = self.catalog.future(symbol, frame, ts(at), future)
                if len(before) != past or len(after) != future or seconds(before[-1]["close_timestamp_utc"]) != at:
                    continue
                if any(set(row["quality_flags"] or []) & set(EXCLUDED) for row in before + after):
                    continue
                bars = [to_bar(row) for row in before]
                return {
                    "id": qid, "symbol": symbol, "base": frame, "at": at, "anchor": bars[-1],
                    "past": bars, "future": [to_bar(row) for row in after],
                    "version": self.version, "source": "histdata",
                }
        raise APIError(422, "no_eligible_window", "No eligible non-repeated window has the requested history, warm-up and future.")

    def view(self, payload):
        symbol, frame = self.checked(payload, version=True)
        at = payload["at"]
        when = ts(at)
        count = whole(payload.get("history"), 1, 10000)
        partial_flags = tuple(flag for flag in EXCLUDED if flag != "incomplete")
        bars = self.catalog.as_of(symbol, frame, when, count + 1, include_partial=True, exclude_quality_flags=partial_flags)
        bars = [row for row in bars if row["close_timestamp_utc"] > when or
                "incomplete" not in (row["quality_flags"] or [])]
        if bars and bars[-1]["close_timestamp_utc"] > when:
            start, _ = bucket_bounds(when, frame_spec(DEFAULT_FRAMES[frame]))
            available = self.instruments[symbol]["frames"].get("M1")
            if (not available or seconds(start) < available["start"] or at - available["end"] > GAP / 1_000_000
                    or not self.span_has_coverage(symbol, seconds(start), at)):
                bars = self.catalog.past(symbol, frame, when, count, exclude_quality_flags=EXCLUDED)
        return [to_bar(row, cutoff=at) for row in bars[-count:]]

    def periods(self, payload):
        symbol, frame = self.checked(payload)
        return self.periods_by_series[symbol, frame]

    def past(self, payload):
        symbol, frame = self.checked(payload, version=True)
        at = ts(payload["at"])
        count = whole(payload.get("count"), 1, 10000)
        return [to_bar(row) for row in self.catalog.past(symbol, frame, at, count, exclude_quality_flags=EXCLUDED)]

    def future(self, payload):
        symbol, frame = self.checked(payload, version=True)
        at = ts(payload["at"])
        count = whole(payload.get("count"), 1, 10000)
        rows = self.catalog.future(symbol, frame, at, count, exclude_quality_flags=("incomplete",))
        return [to_bar(row) for row in rows]

    def minutes(self, payload):
        symbol, frame = self.checked({**payload, "frame": "M1"}, version=True)
        start, end = ts(payload["start"]), ts(payload["until"])
        if end < start:
            raise ValueError("Replay end is earlier than decision")
        if payload["until"] - payload["start"] > MAX_REPLAY_SPAN:
            raise APIError(413, "minute_window_too_large", "Minute replay requires a smaller range.")
        rows = self.catalog.bars(symbol, frame, start, end, limit=MAX_MINUTES)
        return [to_bar(row) for row in rows if row["close_timestamp_utc"] <= end]

    def quality(self, payload):
        symbol, frame = self.checked(payload, version=True)
        return {
            "version": self.version, "symbol": symbol, "frame": frame,
            "first": self.instruments[symbol]["frames"][frame]["start"],
            "last": self.instruments[symbol]["frames"][frame]["end"],
            "majorGaps": [[seconds(start), seconds(end)] for start, end in self.gaps(symbol)],
            "excludedFlags": list(EXCLUDED), "priceBasis": "bid", "hasVolume": False,
        }


def main():
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, default=MARKET / "data")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    service = LocalData(args.data_root, APP / ".local" / "sampling")
    service.refresh()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            self.handle_api()

        def do_POST(self):
            self.handle_api()

        def handle_api(self):
            parsed = urlsplit(self.path)
            try:
                if parsed.path == "/api/access":
                    if self.command != "GET":
                        raise APIError(405, "method_not_allowed", "This endpoint requires GET.")
                    self.send_json(200, service.access)
                    return
                service.refresh()
                if parsed.path == "/api/instruments" and self.command == "GET":
                    self.send_json(200, {"version": service.version, "instruments": list(service.instruments.values())})
                    return
                route = {"/api/random": service.random, "/api/eligible": service.eligible, "/api/view": service.view,
                         "/api/periods": service.periods, "/api/past": service.past, "/api/future": service.future,
                         "/api/minutes": service.minutes, "/api/quality": service.quality}.get(parsed.path)
                if route is None:
                    raise APIError(404, "not_found", "Unknown data endpoint")
                if self.command == "GET":
                    if parsed.path in {"/api/random", "/api/eligible"}:
                        raise APIError(405, "method_not_allowed", "This endpoint requires POST.")
                    fields = {key: values[-1] for key, values in parse_qs(parsed.query).items()}
                    for name in ("at", "history", "count", "start", "until"):
                        if name in fields:
                            fields[name] = int(fields[name])
                else:
                    limit = int(self.headers.get("Content-Length", "0"))
                    if not 1 <= limit <= 200_000:
                        raise APIError(413, "request_size", "Invalid request size")
                    fields = json.loads(self.rfile.read(limit))
                    if not isinstance(fields, dict):
                        raise ValueError("Expected an object")
                self.send_json(200, route(fields))
            except APIError as exc:
                self.send_json(exc.status, {"code": exc.code, "message": str(exc)})
            except AccessError as exc:
                self.send_json(422 if exc.code == "position_horizon_not_allowed" else 400,
                               {"code": exc.code, "message": str(exc)})
            except (KeyError, TypeError, ValueError) as exc:
                self.send_json(400, {"code": "invalid_request", "message": str(exc)})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                self.log_error("%s", exc)
                self.send_json(500, {"code": "data_error", "message": "Unable to query the local data snapshot."})

        def send_json(self, status, obj):
            body = json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()
            use_gzip = len(body) >= 1024 and "gzip" in self.headers.get("Accept-Encoding", "")
            if use_gzip:
                body = gzip.compress(body, compresslevel=3)
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cache-Control", "no-store")
            if use_gzip:
                self.send_header("Content-Encoding", "gzip")
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass

    with HTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"Trade Training data API http://127.0.0.1:{server.server_port}/api/instruments ({len(service.instruments)} symbols)", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    main()
