"""Create a bounded local-only gzip object snapshot, or serve it on loopback."""
import argparse
from datetime import timedelta
import gzip
from hashlib import sha256
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from time import perf_counter
from urllib.parse import urlsplit
from uuid import uuid4

from local_api import APP, MARKET, DEFAULT_FRAMES, LocalData, presentation, seconds
from marketdata.export import export_browser
from marketdata.operations import atomic_text
from marketdata.query import utc

DEFAULT = APP / ".local" / "static"


def export(args):
    root = args.output.resolve()
    if not root.is_relative_to((APP / ".local").resolve()):
        raise ValueError("Output must be under Trade_Training/.local so it stays private")
    start, end = utc(args.start), utc(args.end)
    if not timedelta(0) < end - start <= timedelta(days=370):
        raise ValueError("Explicit export range must be between 0 and 370 days")
    service = LocalData(args.data_root, APP / ".local" / "sampling")
    service.refresh()
    symbols = [part.strip().upper() for part in args.symbols.split(",") if part.strip()]
    frames = [part.strip().upper() for part in args.frames.split(",") if part.strip()]
    if not symbols or not frames or any(frame not in DEFAULT_FRAMES for frame in frames):
        raise ValueError("Specify existing symbols and known timeframes")
    if any(symbol not in service.instruments for symbol in symbols):
        raise ValueError("Unknown symbol in --symbols")
    sizes = {}
    for pair in args.chunk_rows:
        frame, rows = pair.split("=", maxsplit=1)
        if frame not in DEFAULT_FRAMES or not 1 <= int(rows) <= 20000:
            raise ValueError("Chunk overrides must be FRAME=1..20000")
        sizes[frame] = int(rows)
    generation = uuid4().hex
    directory = root / "objects" / generation
    entries, bounds = [], {symbol: {} for symbol in symbols}
    began = perf_counter()
    for frame in sorted(set(frames)):
        rows = sizes.get(frame, 1000)
        folder = directory / frame
        export_browser(
            args.data_root, folder, symbols=symbols, timeframes=[frame], format="json-gzip",
            chunk_rows=rows, start=start, end=end,
        )
        index = json.loads((folder / "index.json").read_text(encoding="utf-8"))
        for entry in index["chunks"]:
            stored = folder / entry["path"]
            encoded = stored.read_bytes()
            entry["sha256"] = sha256(encoded).hexdigest()
            entry["rawSha256"] = sha256(gzip.decompress(encoded)).hexdigest()
            entry["path"] = stored.relative_to(root).as_posix()
            entries.append(entry)
            symbol, count = entry["symbol"], entry["rows"]
            previous = bounds[symbol].setdefault(frame, {
                "start": entry["start"] // 1000, "end": entry["end"] // 1000, "rows": 0,
            })
            previous["start"] = min(previous["start"], entry["start"] // 1000)
            previous["end"] = max(previous["end"], entry["end"] // 1000)
            previous["rows"] += count
    if not entries:
        raise ValueError("No existing bars match this sample")
    result = {
        "schema": 1, "source": "histdata", "format": "json-gzip",
        "version": f"{service.version}-{generation}",
        "instruments": [presentation(symbol, bounds[symbol]) for symbol in symbols],
        "gaps": {
            symbol: [[seconds(left), seconds(right)] for left, right in service.gaps(symbol)
                     if left < end and right > start] for symbol in symbols
        },
        "chunks": entries,
    }
    atomic_text(root / "index.json", json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
    print(json.dumps({
        "index": str(root / "index.json"), "version": result["version"],
        "chunks": len(entries), "rows": sum(item["rows"] for item in entries),
        "bytes": sum(item["bytes"] for item in entries), "elapsed_ms": round((perf_counter() - began) * 1000),
    }))


def serve(args):
    folder = args.output.resolve()
    if not folder.is_relative_to((APP / ".local").resolve()) or not (folder / "index.json").is_file():
        raise ValueError("Generate a local-only snapshot first")

    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *values, **options):
            super().__init__(*values, directory=str(folder), **options)

        def list_directory(self, path):
            self.send_error(404)
            return None

        def end_headers(self):
            origin = self.headers.get("Origin", "")
            parsed = urlsplit(origin)
            if parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost", "::1"}:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("X-Content-Type-Options", "nosniff")
            super().end_headers()

    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        print(f"Private static sample http://127.0.0.1:{args.port}/index.json", flush=True)
        server.serve_forever()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    generator = sub.add_parser("export")
    generator.add_argument("--data-root", type=Path, default=MARKET / "data")
    generator.add_argument("--output", type=Path, default=DEFAULT)
    generator.add_argument("--symbols", default="XAUUSD", help="Comma-separated symbols (default: %(default)s)")
    generator.add_argument("--frames", default=",".join(DEFAULT_FRAMES))
    generator.add_argument("--start", required=True)
    generator.add_argument("--end", required=True)
    generator.add_argument("--chunk-rows", action="append", default=[], metavar="M1=5000")
    server = sub.add_parser("serve")
    server.add_argument("--port", type=int, default=8766)
    server.add_argument("--output", type=Path, default=DEFAULT)
    args = parser.parse_args()
    (export if args.action == "export" else serve)(args)


if __name__ == "__main__":
    main()
