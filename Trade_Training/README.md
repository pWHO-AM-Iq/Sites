# Trade Training

HistDataの過去チャートを使う、ログイン不要のトレード練習ワークスペースです。新規プロファイルの初期銘柄は金／米ドル（XAUUSD）で、取引基準足M5、過去200本表示、日時非表示です。方向予測は1セット5問で、各問は10本先を予測します。ポジション練習は1セット3取引です。無料プランでは、各注文の約定待ちと保有に合計100本の取引基準足を使えます。

## ローカルで起動する

WindowsでNode.js 22.14.0、npm 10.9.2、隣接する `market-data` のPython 3.12環境を使って確認しています。コマンドはこのフォルダーから実行します。

```powershell
Set-Location D:\work\Sites\Trade_Training
npm ci
npm start
```

[http://127.0.0.1:5173/](http://127.0.0.1:5173/) を開きます。このコマンドは読取専用APIとViteをループバックに起動します。すでに同じAPIが動いていれば再利用します。停止は起動した端末で Ctrl+C を押します。別のPythonを使う場合は `MARKET_PYTHON` に `market-data` の依存関係が揃った実行ファイルを指定します。

### 最初の問題を解く

1. 左上の銘柄名を押すと、検索、資産クラス、お気に入りから銘柄を選べます。保存済みの銘柄と履歴は引き続き使えます。設定で出題対象日、出題数、予測本数、表示範囲、再生速度を変更できます。
2. チャート上部の表示足を選ぶと、同じ問題の同じ判断時刻を別の時間足で確認できます。取引基準足を変更すると新しい問題になります。
3. 方向予測では LONG、SHORT、STAY を選ぶと自動再生が始まります。キーボードの 1・2・3 でも回答できます。「結果まで早送り」と「通常再生に戻す」で、ローソク足を追いながら速度を切り替えられます。最後の足を表示してから採点します。
4. ポジション練習は売買方向と予定注文価格で注文方法が決まります。買いなら判断価格より下が指値、上が逆指値で、売りは反対です。「判断価格を使う」で同値に置くと、次に観測した1分足の始値で成行約定します。初期価格は直近の確定足の値幅を基に設定し、入力または中央線のドラッグで調整できます。予定注文価格を移動するとTP・SLも同じ値幅だけ動きます。
5. ポジション練習では、注文価格・TP・SLを決めて確定すると、条件が固定され自動再生が始まります。約定後はTP・SLへの到達で決済します。期限に達したときは、保有中ならその時点の終値で決済し、注文待ちなら失効します。
6. 最終問の結果からセット成績を開き、「次のセットへ」で新しいセットを始めます。成績画面にはモード別の集計とJSONの書き出し・取り込みがあります。履歴はこのブラウザーのIndexedDBに保存されます。ChromeでHTTPキャッシュのみを消しても履歴は残ります。サイトデータを消す前や端末を変える際は、JSONに書き出すと復元できます。

無料の上限は、注文待ちと保有を合わせて取引基準足100本です。初期設定のM5なら、連続した取引時間で500分（8時間20分）です。表示をM1に切り替えても期限はM5の100本目にあります。約定・TP・SLの判定には各1分足を使います。有料プランでは注文確定前に1〜500本を選べます。上限は運営設定で調整できます。ローカルでは運営者がAPI起動時に有料動作を検証できます。会員ログイン・課金と、別端末から過去成績を呼び出すアカウント履歴は将来の機能です。[運営設定と検証手順](docs/access.md)

画面は日本語・英語、ダーク・ライトに対応します。スマートフォンではチャート下の操作パネルを使います。

チャートには水平線、垂直線、トレンドライン、レクタングル、フィボナッチ、値幅計測を描けます。SMA、EMA、Bollinger Bands、RSI、MACD、ATR、Stochasticを同時に複数設定でき、下部ペインも同じ時間位置で動きます。[チャート操作](docs/chart.md) · [設定・成績](docs/profile.md)

## データを選ぶ

| 用途 | 起動・接続 | 価格の出所 |
| --- | --- | --- |
| 日常のローカル練習 | `npm start` からポート5173 | 隣の `market-data/data/database/catalog-current` が指すDuckDBとParquet。実測66銘柄、16時間足、M1は401,124,098本 |
| 静的ビルドの検証 | `npm run build` と `npm run preview` からポート4173 | 別途用意したgzip JSONの索引とチャンク。開発APIを停止しても静的ファイル一式で動作 |
| 合成データでの機能テスト | 開発URLに `?provider=fixture` を追加 | 決定論的な合成OHLC。UIに合成と表示し、履歴とエクスポートを実データ用から分離 |

ローカル練習は既存データベースを再構築せずに開きます。配布一覧1,969件中96件のM1原本が取得できていないため、銘柄の先頭・末尾だけでは出題できる範囲を表せません。APIは有効な過去足、ウォームアップ、未来足、品質条件をすべて満たす開始地点から一様に選びます。ランダム銘柄モードでは出題可能な銘柄を等確率で選び、その銘柄内の適格地点を等確率で選びます。指数関連銘柄の表示名・性質はデータ提供元のマスターを使います。[データ接続・条件](docs/data.md)

### 静的配信を手元で再現する

`--symbols` を省略すると、初期銘柄の金／米ドル（XAUUSD）を出力します。金を収録していない旧データセットを初期設定で開くと、収録済みのEURUSD、または一覧の先頭の銘柄で練習できます。金を含むデータセットに戻すと、再びXAUUSDで始まります。

複数銘柄を収録する場合は、次の例のようにカンマで区切って指定します。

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
..\market-data\.venv\Scripts\python.exe -m pytest -q tests/test_data_quality.py tests/test_training_access.py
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
