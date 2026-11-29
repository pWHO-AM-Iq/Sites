"""Compare private gzip delivery models on a fixed real M1 slice."""
from collections import defaultdict
from datetime import timedelta
import gzip
import json
from random import Random
from statistics import median
from time import perf_counter

import psutil
from local_api import APP, MARKET, LocalData
from marketdata.export import encode
from marketdata.export import _wire


def summarize(label, files, needs, first):
    duration, decoded_bytes = [], []
    seen, reused, lookups = set(), 0, 0
    peak = psutil.Process().memory_info().rss
    for wanted in needs:
        for key in wanted:
            lookups += 1
            if key in seen:
                reused += 1
                continue
            seen.add(key)
            start = perf_counter()
            body = gzip.decompress(files[key])
            json.loads(body)
            duration.append((perf_counter() - start) * 1000)
            decoded_bytes.append(len(body))
            peak = max(peak, psutil.Process().memory_info().rss)
    return {
        "model": label, "objects_in_slice": len(files),
        "slice_bytes": sum(map(len, files.values())),
        "first_question_objects": len(first),
        "first_question_bytes": sum(len(files[key]) for key in first),
        "transfers_in_40_question_session": len(seen),
        "transferred_session_bytes": sum(len(files[key]) for key in seen),
        "unique_decode_median_ms": round(median(duration), 3),
        "decode_max_ms": round(max(duration), 3),
        "largest_uncompressed_object_bytes": max(decoded_bytes),
        "cache_reuse_percent": round(100 * reused / lookups, 1),
        "python_rss_high_water_sample_bytes": peak,
    }


def main():
    catalog = LocalData(MARKET / "data", APP / ".local" / "sampling")
    catalog.refresh()
    rows = catalog.catalog.bars("EURUSD", "M1", "2024-02-01", "2024-03-01")
    wire = _wire(rows)
    rng = Random(413)
    history, future = 400, 10
    anchors = [rng.randrange(history, len(wire) - future) for _ in range(40)]
    results = []
    question_windows = [wire[at - history:at + future] for at in anchors]
    individual = {i: encode(rows, "json-gzip") for i, rows in enumerate(question_windows)}
    requests = [[i] for i in range(len(question_windows))]
    results.append(summarize("one_question", individual, requests, requests[0]))
    grouped = {i // 8: encode(question_windows[i:i + 8], "json-gzip") for i in range(0, len(question_windows), 8)}
    requests = [[i // 8] for i in range(len(question_windows))]
    results.append(summarize("eight_questions", grouped, requests, requests[0]))
    for width in [1000, 5000, 10000]:
        objects = {i // width: encode(wire[i:i + width], "json-gzip") for i in range(0, len(wire), width)}
        requests = [list(range((i - history) // width, (i + future - 1) // width + 1)) for i in anchors]
        results.append(summarize(f"{width}_bars", objects, requests, requests[0]))
    daily = defaultdict(list)
    day_ms = timedelta(days=1).total_seconds() * 1000
    for row in wire:
        daily[int(row[3] // day_ms)].append(row)
    objects = {day: encode(bars, "json-gzip") for day, bars in daily.items()}
    requests = [sorted({int(row[3] // day_ms) for row in wire[at - history:at + future]}) for at in anchors]
    results.append(summarize("utc_day", objects, requests, requests[0]))
    print(json.dumps({
        "symbol": "EURUSD", "frame": "M1", "month": "202402", "rows": len(wire),
        "alternatives": results, "storage": "existing parquet / real bid OHLC", "version": catalog.version,
        "notes": "Same 40 seeded question anchors. Question/batch byte totals cover the 40 prepared questions; reusable size and UTC day totals cover the entire month. No network; cache cold at session start. Timing/working set is Python, not browser.",
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
