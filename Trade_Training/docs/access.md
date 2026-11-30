# ポジション練習の本数と利用権限

運用者は `configs/training-access.json` の `position` を編集する。値は取引基準足の確定済み実在本数で、表示足・経過分数・欠損を補う足に置き換えない。設定の関係は `1 ≤ freeBars ≤ paidMaxBars ≤ technicalMaxBars ≤ 5000`。

| 入力 | 現在値 | 効果 |
| --- | ---: | --- |
| `freeBars` | 100 | 無料の固定上限。有料でまだ設定していない場合の初期値。 |
| `paidMaxBars` | 500 | 有料利用者が選択できる整数の上限。下限は1本。 |
| `technicalMaxBars` | 5,000 | アプリが許容する技術上限。銘柄や期間ごとのデータ量により利用できる本数は変わる。 |

商用の会員管理や支払いとの接続は未実装。

本数は1問の注文確定から数える。100本のうち40本目の終わりで約定した場合、残りは60本。利確・損切りが先に成立すればそこで終了する。期限時に保有中なら終値で決済し、未約定なら注文を失効させる。どちらのプランも、注文確定後は本数と売買条件を固定する。

## ローカル実データでプランを確認する

既存の market-data Python 環境でアダプターを起動する。`TRADE_TRAINING_PLAN` はローカルの運用者が Python プロセスを起動する前に指定する。プロセスを再起動すると反映される。アプリを再読込すると新しい権限を取得する。

```powershell
# 無料の確認（通常は指定なしで無料）
Remove-Item Env:TRADE_TRAINING_PLAN -ErrorAction SilentlyContinue
..\market-data\.venv\Scripts\python.exe scripts\local_api.py

# 有料動作の確認（先に前のサーバーを停止する）
$env:TRADE_TRAINING_PLAN = 'paid'
..\market-data\.venv\Scripts\python.exe scripts\local_api.py
```

開発ブラウザーからは `GET /api/access` で起動時の利用権限を取得する。Fixture と静的プロバイダーは無料の権限で動作する。URL のプラン指定、ブラウザーの保存値、試行リクエストのプラン指定による切り替えはできない。

ポジション出題は `/api/eligible` と `/api/random` に `purpose: "position"` と必要な `horizon` を送る。ローカル API は受信した本数を起動時に確定した権限で検証する。無料の固定値と異なる場合、または有料の許容範囲外の場合は `position_horizon_not_allowed` を返す。権限や上限を送信した場合は `operator_controls_forbidden` を返す。Direction や時系列照会は従来のデータ API を使用する。

## 信頼境界

ローカル API は `127.0.0.1` にだけバインドする。`paid` はこの端末の開発用サーバー全体に適用する検証設定で、利用者本人を認証する設定ではない。`/api/access` を公開環境へ転送しない。

静的データの読み取り権限とトレーニング規則は別に扱う。静的配信や汎用のローカル時系列 API は、開発者ツールからのデータ確認を防ぐ仕組みを持たない。実際の課金や会員ごとの強制には、認証されたセッションを基にサーバー側で権限を決定する必要がある。
