# ローカルプロフィールと成績 / Local profile and results

The browser stores settings, indicator configurations, favorites, the 12 most recent instruments and both result histories in IndexedDB. Historical data uses `trade-training-profile-histdata`. Synthetic data uses `trade-training-profile-fixture`. The synthetic provider selects its profile automatically. For a synthetic static manifest, select `?provider=static&profile=fixture` and supply the manifest location as usual. Browser storage is scoped to the origin, so different hosts, ports and browsers use independent profiles.

The application hydrates the profile before the first question. Each change reads the latest profile and applies its specific edit in a single IndexedDB transaction. Tabs refresh through BroadcastChannel where supported. Independent setting edits and new results merge across tabs. For conflicting edits to the same setting, the latest committed edit wins. Confirmed deletion removes both modes’ results in transaction order. Settings edits and retries of older background recordings preserve the deletion. An explicit import can restore records from an export. The dialog shows when browser storage fails.

The results dialog exports a version 1 JSON document with a source field. Imports validate the schema, source and every record before merging by ID. If an ID already exists, the stored record is kept. Early untagged exports cannot identify synthetic results reliably, so import requires a file with the matching source field.

Version 1 backups from the earlier immediate-entry and pending-order models remain readable. Current position records retain the requested entry, observed fill, original TP/SL, timestamped changes and the final active TP/SL. Manual exits have their own count and contribute their realized P/L and R. R uses the original risk at the fill throughout the trade, including after a level change. Statistics count all orders as submissions and show expired orders and orders with unknown fill status separately. Only positions with a realized result affect wins, losses, cumulative P/L, R, profit factor and drawdown.

Ordinary HTTP cache clearing leaves IndexedDB history intact. Deleting the site's stored data or IndexedDB removes the local history, settings, indicators and favorites. Another browser, profile, device or origin has its own history. Export results as JSON before clearing site data, then import the file in the matching data-source mode to restore or move the results. The export contains results only.

Current history stays in the browser for both access tiers. Account-linked subscriber history would require a future authenticated service, explicit storage and retention rules, and an import path from existing local data.

Date inputs use UTC calendar dates and include the selected end day. Instrument availability checks the catalog for coverage and the minimum number of required candles. The provider checks the sampled interval for gaps and data quality before starting training. The catalog summary cannot determine whether every interval inside the selected dates is usable.

Japanese is the default language and dark is the default theme. Both can be changed from Settings.
