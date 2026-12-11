# Peak Integrator（Web版）

XRD・IR などのスペクトルをピークフィットし、ピーク面積の比較・レポート作成・暗号化保存ができる Web アプリです。
計算はすべて利用者のブラウザ内で行い、測定データがサーバーに送られることはありません（クラウド保存するときも、ブラウザで暗号化した後のデータだけが送られます）。

## フォルダの中身

| ファイル | 役割 |
|---|---|
| `index.html` / `style.css` / `app.js` | アプリ本体（このフォルダごと Web に置けば動きます） |
| `config.js` | ログインとクラウド保存の設定（Supabase の URL と公開用の鍵） |
| `supabase/schema.sql` | Supabase に作るテーブルとアクセス制御 |
| `source/` | 修正用のソース (`peak_integrator.src.html`) と、そこから本体を作るスクリプト |

`config.js` が空のままでも、解析・レポート・暗号化ファイル（.pij.json）への保存は使えます。ログインとクラウド保存を使う場合だけ、下の「2」を行ってください。

---

## 1. 手元で動かしてみる

このフォルダで次を実行し、ブラウザで http://localhost:8000 を開きます。

```
python -m http.server 8000
```

（`index.html` をダブルクリックしても動きますが、ログイン機能は http:// で開いたときだけ使えます）

## 2. Supabase の準備（ログインとクラウド保存を使う場合）

Supabase の画面の名前は変わることがあります。見つからない場合は公式ドキュメントで確認してください。

1. https://supabase.com でアカウントを作り、**New project** を作成します（リージョンは Tokyo を推奨）。
2. 左メニューの **SQL Editor** を開き、`supabase/schema.sql` の中身を貼り付けて **Run** します。
3. **Authentication → Sign In / Providers** で Email を有効にします。
   研究室での試用中は **Allow new users to sign up をオフ** にして、知らない人が登録できないようにします。
4. **Authentication → Users → Add user → Create new user** で、メンバーごとにメールアドレスと初期パスワードを登録します（Auto Confirm をオン）。
   初期パスワードを本人に伝え、最初のログイン後に、アプリの「ログインパスワードを変更」で変えてもらいます。
5. **Project Settings → API Keys** から **Project URL** と **Publishable key**（古いプロジェクトでは anon key）をコピーし、`config.js` に貼ります。

   ```js
   window.PI_CONFIG = {
     supabaseUrl: "https://xxxxxxxx.supabase.co",
     supabaseKey: "sb_publishable_xxxxxxxx",
     allowSignup: false,
   };
   ```

   **secret key / service_role key は絶対に書かないでください。** これらは全データを読み書きできる管理者用の鍵です。Publishable key は公開しても問題ない鍵で、各ユーザーが読めるのは自分の行だけです（schema.sql の行単位アクセス制御による）。
6. 公開URLが決まったら（下の「3」）、**Authentication → URL Configuration** の Site URL と Redirect URLs にそのURLを登録します（パスワード再設定メールのリンク先になります）。

## 3. Web に公開する

### GitHub Pages を使う場合（無料）

1. GitHub で新しいリポジトリを作り、このフォルダの中身（`index.html` が一番上の階層に来るように）をアップロードします。
2. リポジトリの **Settings → Pages** で、Branch を `main`、フォルダを `/ (root)` にして保存します。
3. 数分後に `https://<ユーザー名>.github.io/<リポジトリ名>/` で開けるようになります。

無料プランでは公開リポジトリにする必要があります。コードが見えても問題はありません（測定データやパスワードは含まれていません）。
コードも非公開にしたい場合は、Cloudflare Pages（フォルダを直接アップロード可能）などを使ってください。

### Supabase に独自ドメインを使う場合

`index.html` の Content-Security-Policy の `connect-src` に、そのドメインを追加してください（初期状態では `*.supabase.co` だけに通信を許可しています）。

---

## データを守る仕組み

- **計算はブラウザ内**：スペクトルの解析・フィットは利用者の PC で行い、測定データはどこにも送りません。
- **保存はブラウザで暗号化してから**：AES-256-GCM で暗号化し、鍵は「保存庫のパスワード」から PBKDF2-SHA-256（60 万回）で作ります。パスワードと鍵はブラウザの外に出ません。サーバー（Supabase）にあるのは暗号文だけで、**サーバーの管理者も中身を読めません**。プロジェクト名・ファイル名も暗号化しています。
- **本人以外は読めない**：Supabase の行単位アクセス制御で、各ユーザーは自分の行しか読み書きできません。ログインしていない人は何も読めません。
- **ファイルで渡す場合も暗号化**：.pij.json はパスワードがないと開けません。
- **改ざん対策**：外部から読み込むライブラリ（Plotly、supabase-js）には改ざん検知（SRI）を付け、ページが通信できる先を制限しています（Content-Security-Policy）。
- **自動ロック**：30 分操作がないと、保存庫の鍵をメモリから消します。

### 注意
- **保存庫のパスワードは誰にも復元できません。** 忘れると、その保存庫のデータは開けなくなります。大事な解析は暗号化ファイルにも書き出してください。
- ログインパスワード（Supabase で管理）と保存庫のパスワード（暗号化用）は別のものです。ログインパスワードを変えても保存庫のパスワードは変わりません。
- 未発表データを学外のサービスに置くことになるため、研究室・大学の情報管理の決まりを確認してください。

---

## 一般公開に向けて

1. `config.js` の `allowSignup` を `true` にし、Supabase の「Allow new users to sign up」をオンにします（登録時に確認メールが届きます）。
2. 利用規約・プライバシーポリシー・問い合わせ先をページに追加します。
3. Supabase の無料プランの制限（容量、しばらく使われないとプロジェクトが一時停止する、など）を公式サイトで確認し、必要なら有料プランを検討します。
4. 必要なら独自ドメインを設定します。

## アプリを更新するには

本体のソースは `source/peak_integrator.src.html` です。編集後、`source` フォルダで次を実行すると、`index.html`・`style.css`・`app.js` が作り直されます（`config.js` は上書きされません）。

```
python build_web.py peak_integrator.src.html ..
```

その後、変更をコミットして GitHub に送れば (push)、数分で公開ページに反映されます。

測定データ (.ras / .csv / .pij.json など) は `.gitignore` で GitHub に上がらないようにしてあります。このフォルダに測定データを置かないでください。
