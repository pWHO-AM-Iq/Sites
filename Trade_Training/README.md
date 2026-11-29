# Trade Training

HistDataの過去チャートを使う、ログイン不要のトレード練習ワークスペースです。方向予測と仮想ポジションの2種類の練習ができます。初期設定はEURUSD、取引基準足M5、過去200本表示、10本先予測、日時非表示です。

## ローカルで起動する

WindowsでNode.js 22.14.0、npm 10.9.2、隣接する `market-data` のPython 3.12環境を使って確認しています。コマンドはこのフォルダーから実行します。

```powershell
Set-Location D:\work\Sites\Trade_Training
npm ci
npm start
```

[http://127.0.0.1:5173/](http://127.0.0.1:5173/) を開きます。このコマンドは読取専用APIとViteをループバックに起動します。すでに同じAPIが動いていれば再利用します。停止は起動した端末で Ctrl+C を押します。別のPythonを使う場合は `MARKET_PYTHON` に `market-data` の依存関係が揃った実行ファイルを指定します。

### 最初の問題を解く

1. 左上の銘柄名で検索・資産クラス・お気に入りを選びます。設定で出題対象日、出題数、予測本数、表示範囲、再生速度を変更できます。
2. チャート上部の表示足を選ぶと、同じ問題の同じ判断時刻を別の時間足で確認できます。取引基準足を変更すると新しい問題になります。
3. 方向予測では LONG、SHORT、STAY を選びます。キーボードの 1・2・3 でも回答できます。再生、一時停止、1本進む、結果まで進むを使用できます。
4. ポジション練習では方向、Entry、TP、SLとリスクを指定します。TP・SLと領域幅はチャート上でも調整できます。確定後はM1を順に照合し、利確・損切り・時間切れ・判定不能を記録します。
5. 成績画面ではモード別の集計、履歴のJSON書き出し・取り込みができます。日本語・英語、ダーク・ライトに対応します。スマートフォンではチャート下の操作パネルを使用します。

チャートには水平線、垂直線、トレンドライン、レクタングル、フィボナッチ、値幅計測を描けます。SMA、EMA、Bollinger Bands、RSI、MACD、ATR、Stochasticを同時に複数設定でき、下部ペインも同じ時間位置で動きます。[チャート操作](docs/chart.md) · [設定・成績](docs/profile.md)

## データを選ぶ

| 用途 | 起動・接続 | 価格の出所 |
| --- | --- | --- |
| 日常のローカル練習 | `npm start` からポート5173 | 隣の `market-data/data/database/catalog-current` が指すDuckDBとParquet。実測66銘柄、16時間足、M1は401,124,098本 |
| 静的ビルドの検証 | `npm run build` と `npm run preview` からポート4173 | 別途用意したgzip JSONの索引とチャンク。開発APIを停止しても静的ファイル一式で動作 |
| 合成データでの機能テスト | 開発URLに `?provider=fixture` を追加 | 決定論的な合成OHLC。UIに合成と表示し、履歴とエクスポートを実データ用から分離 |

ローカル練習は既存データベースを再構築せずに開きます。配布一覧1,969件中96件のM1原本が取得できていないため、銘柄の先頭・末尾だけでは出題できる範囲を表せません。APIは有効な過去足、ウォームアップ、未来足、品質条件をすべて満たす開始地点から一様に選びます。ランダム銘柄モードでは出題可能な銘柄を等確率で選び、その銘柄内の適格地点を等確率で選びます。指数関連銘柄の表示名・性質はデータ提供元のマスターを使います。[データ接続・条件](docs/data.md)

### 静的配信を手元で再現する

```powershell
..\market-data\.venv\Scripts\python.exe scripts\static_data.py export --symbols EURUSD,USDJPY,XAUUSD,JPXJPY --start 2024-01-01 --end 2024-03-01 --output .local/interactive-market
..\market-data\.venv\Scripts\python.exe scripts\static_data.py serve --output .local/interactive-market
```

別の端末で次を実行し、[http://127.0.0.1:4173/](http://127.0.0.1:4173/) を開きます。

```powershell
npm run build
npm run preview
```

Viteのローカルプレビューは `/market-data/` をポート8766の静的ファイルに転送します。別の静的HTTPサーバーでも `dist/` と索引・チャンクを同じURL構成で配信できます。独立した索引URLを指定する場合は `?provider=static&data=<URLエンコードした索引URL>` を使います。ブラウザーは必要なチャンクをSHA-256で検証してIndexedDBに保存します。サンプルは4銘柄・2か月から生成した424,035本、476チャンクです。銘柄・時間足ごとの区間を配信するため、4億本のM1を一括でブラウザーに渡す必要はありません。[配信方式6種類の比較](docs/delivery-benchmark.md)

## 判断時刻と約定

判断時刻は取引基準足の確定時刻です。指標、価格軸、クロスヘア、描画のスナップ先には、その時刻までに表示できるデータだけを渡します。途中の上位足は確定済みM1から再構成し、必要な記録が足りない場合は表示を省きます。答えと照合する未来足はチャートに登録せず、再生に合わせて解放します。

仮想約定はBidベースのM1を時系列順に検査します。同じM1でTPとSLに触れたときの初期値は判定不能で、設定でSL優先を選べます。観測済みの連続するM1が境界を飛び越えて始まった場合は、その始値で判定します。未観測の間隔は判定不能です。仮定スプレッドと往復コストを1単位の価格幅で指定できます。実際のAskや注文板による約定、取引所公式の実出来高の表示は対象外です。[判定・指標の計算仕様](docs/engines.md)

## 検証する

```powershell
npm test
..\market-data\.venv\Scripts\python.exe -m pytest -q tests/test_data_quality.py
npm run build
```

Chromeを使うブラウザーテストは、上記の実API、静的サーバー、ビルドプレビューを起動した状態で次を実行します。環境変数を付けると、通常はスキップする実市場データ統合テストも実行します。

```powershell
$env:TRADE_REAL_DATA = '1'
npm test
npm run test:e2e
node scripts/check-workspace.mjs
node scripts/benchmark-delivery.mjs
```

[検証結果・実装範囲](docs/validation.md) · [PCスクリーンショット（ローカル）](.local/qa/desktop.png) · [スマートフォン（ローカル）](.local/qa/mobile.png) · [ポジション操作（ローカル）](.local/qa/position.png)

## 構成とライセンス

| 場所 | 役割 |
| --- | --- |
| `src/app`・`src/stores` | ワークスペース、問題・再生状態、設定・成績。契約状態とオプションの広告表示を分離 |
| `src/components`・`src/i18n`・`src/styles` | チャート・描画、パネル、ダイアログ、日英表示、レスポンシブレイアウト |
| `src/data` | データ提供元の共通API、ローカル・静的・合成プロバイダー、キャッシュ、コーデック |
| `src/engines`・`src/hooks`・`src/workers` | 判定、指標、成績、表示可能な足の選択。大きな指標計算はWorkerで処理 |
| `scripts`・`tests`・`docs` | ローカルAPI、静的出力、ブラウザー計測、自動テスト、設計・検証記録 |

ビルドはReact 19.3.1、TypeScript 5.9.3、Vite 8.4.0、Zustand 5.1.0、Lightweight Charts 5.3.0 と `@openai/sites-vite-plugin` 0.2.0を使用します。サイト登録前の `.openai/hosting.json` は静的出力 `dist` を指定します。プラグインが本番ビルドに設定をコピーし、ビルド後に配布物を検査します。D1・R2・広告・決済への接続はありません。[公式Sites開発ツール](https://github.com/openai/sites) · [Sites Viteプラグイン](https://github.com/openai/sites/tree/main/packages/sites-vite-plugin)

チャート描画はTradingView Lightweight Charts™を使用し、画面に帰属表示を掲載しています。描画ツールはSeries Primitivesで実装しました。[公式ドキュメント](https://tradingview.github.io/lightweight-charts/) · [Series Primitives](https://tradingview.github.io/lightweight-charts/docs/plugins/series-primitives) · [公式リポジトリ](https://github.com/tradingview/lightweight-charts) · [NOTICE](public/licenses/TradingView-NOTICE.txt) · [Apache License 2.0](public/licenses/Apache-2.0.txt)

HistDataの商用利用・第三者表示の許諾は未確認です。実データ・実チャート画像・エクスポート・データベースはローカルのGit除外領域に置き、GitHubへは今回のソース、設定、テスト、文書だけを反映します。[ローカルデータベースの権利確認記録](../market-data/docs/provider.md) · [HistData公式FAQ](https://www.histdata.com/f-a-q/)
