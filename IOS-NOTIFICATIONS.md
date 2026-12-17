# iPhoneのお知らせとWeb管理画面

## 公開場所

- ダッシュボード: https://eikaiwaapp.vercel.app/admin
- プッシュ通知の作成・履歴: https://eikaiwaapp.vercel.app/admin/push
- 公開方法: 既存のGitHub mainブランチから、既存Vercelプロジェクト `eikaiwaapp` へ自動公開。`vercel.json` でNext.jsビルドを明示。Cloudflare用の任意スクリプトは変更しない。
- 管理者認証: 既存Supabase Authのメールリンク。配信APIではトークンをSupabase Authで検証した後、既存 `speakup_admins` の登録メールを照合する。UIだけの権限チェックではない。

## できること

タイトル・本文・種類・アプリ内リンク先を指定して下書き保存。端末での見え方をプレビューして、確認後に配信する。全登録iPhoneまたはテスト端末1台を選べる。テスト通知は通常のお知らせ一覧に表示しない。

Appleの設定がない間はプッシュ配信を停止し、下書きと「アプリ内だけに公開」を利用できる。アプリにはお知らせ一覧・詳細・未読表示・通知受信設定を実装。Appleが送信を受け付けても、実際の表示・既読は確認できないため、管理画面は「受付台数」と表示する。

配信先はiPhoneアプリのみ。既存Web Pushの端末・配信処理は利用しない。既存メンテナンス画面の切り替えは維持し、その保存時のWebプッシュ送信は行わない。

## サーバー

既存管理用Supabaseプロジェクト `xmmlepiluiqblcgyqcsu` に `speakup-ios-notifications` Edge Functionを追加。

- `supabase-ios-notifications.sql`: 端末・お知らせ・端末別配信結果。RLSを有効化し、anon/authenticatedからの直接操作を禁止。service_roleだけが操作する。
- `supabase/functions/speakup-ios-notifications/index.ts`: 管理者認可、下書き保存、公開、配信、再試行。公開feedは公開済み・非テストのお知らせだけを返す。
- `supabase/functions/speakup-ios-notifications/apns.ts`: ES256のAPNs認証、sandbox/productionへの配信。

端末登録にはKeychainに保存したランダムな端末ID・秘密値を使い、サーバーには秘密値のSHA-256のみを保存する。端末IDだけで他の端末を解除できない。管理画面にはAPNsトークンと登録秘密値を返さない。送信の開始は状態条件つきの更新で排他し、送信済み端末を再試行対象から除外する。端末ごとのAPNs IDと通知IDによるcollapse IDを固定し、結果が不明な場合の再試行にも同じIDを利用する。送信が中断した場合、10分経過後のダッシュボード読込で再試行可能になる。

## Appleへの登録後に行う設定

1. Apple Developer Programに登録し、識別子 `app.atsufumi.ikapa.eikaiwaios` のPush Notificationsを有効化。
2. APNs認証キー（.p8）を作成。秘密キーをチャットやGitへ貼らず、SupabaseのEdge Functions Secretsに以下を登録する。
   - `APNS_KEY_ID`: AppleのKey ID
   - `APNS_TEAM_ID`: AppleのTeam ID
   - `APNS_PRIVATE_KEY`: .p8のPEM全文。実改行、またはリテラルの `\n` を含む形式に対応。
   - `APNS_BUNDLE_ID`: `app.atsufumi.ikapa.eikaiwaios`（省略時もこの識別子）
3. Edge Functionを再公開し、Web管理画面で「準備完了」になることを確認。
4. Xcodeのターゲット設定で `SPEAKUP_REMOTE_PUSH_ENABLED=YES`、`SPEAKUP_PUSH_ENTITLEMENTS=Configuration/SpeakUpPush.entitlements` を指定し、Push Notifications対応のプロビジョニングを使用する。
5. 通常の開発実機では `SPEAKUP_APS_ENVIRONMENT=development`、必要なら `SPEAKUP_APNS_ENVIRONMENT=sandbox`。TestFlight/App Storeでは配布用のproduction entitlementと `SPEAKUP_APNS_ENVIRONMENT=production` を使用する。APNsの送信環境と署名entitlementを一致させる。
6. 実機に更新アプリを入れ、「お知らせの通知設定」で受信をオンにする。管理画面のテスト端末でその端末を選んで確認する。

有料登録前の既定ビルドでは上記entitlementを追加せず、通知登録ボタンを準備中として表示する。無料チームでの署名エラーを避け、アプリ内お知らせは利用できるようにしている。

## 確認

- `node --test tests/ios-notifications.test.mjs`: 非管理者拒否、下書き非公開、入力検証、端末所有証明、秘密情報の非公開、APNs署名検証、環境選択、失敗と重複のない再試行。
- `node node_modules/typescript/bin/tsc --noEmit`
- `node node_modules/next/dist/bin/next build`
- iOSシミュレータ用ビルド。APNs実送信は有料登録・認証キー・対応する署名の実機が揃ってから確認する。
