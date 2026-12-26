Banger
======

**動くプレゼンを、HTML 1 枚で書く。**

[English](README.md) | 日本語

![Banger の発表を上から見たところ。6 つのフレームがキャンバスに並んでいる](docs/images/showcase-overview.png)

Banger は、フレームをキャンバスの上に並べ、その間をカメラで移動します。数字に寄り、次の話へ滑らかに移り、最後に引いて全体を見せる、という発表ができます。めくるスライドはなく、ビルドも要りません。発表は HTML 1 枚で、どのブラウザでも開け、git で管理でき、AI が最初から最後まで書ける大きさに収まります。

## 特徴

- **1 ファイル、1 行。** `<script>` タグ 1 つでランタイムを読み込み、`bang-*` 要素で発表を書きます。バンドラーもフレームワークも、専用のエディタも要りません。
- **めくらず、動く。** フレームは格子の上に置きます。停止点が、カメラの止まる場所を決めます。フレーム全体、その一部、その中の 1 つの要素、全体の見渡し、のいずれかです。
- **何もしなくても見栄えがよい。** 大きさ・色の調子・間隔は自由な CSS ではなくトークンで選ぶので、誰が書いてもデザインシステムから外れません。同梱のテーマを選ぶか、色とフォントを自分で決められます。読みにくい色の組み合わせは警告されます。
- **AI と書くために作った。** 語彙は小さく、`skill/` に説明があります。AI は発表を書き、`banger snap` で停止点をすべて画像にし、その画像を見てはみ出しを直せます。
- **本番で使える。** 箇条書きとグラフの系列を段階的に出す、要素を下や横から出す、1 つの停止点だけ切り替えにする、発表者ノートを別のウィンドウに出す、全画面にする、文字を選べる PDF に書き出す、ができます。

![カードが 3 枚並んだ 1 つのフレーム](docs/images/showcase-frame.png)

## 試す

次を `index.html` として保存し、ブラウザで開きます。右矢印で進み、`o` でキャンバス全体を見られます。

```html
<!doctype html>
<meta charset="utf-8">
<title>My talk</title>
<script type="module" src="https://cdn.jsdelivr.net/npm/@bangerpage/core@0.8.1-rc.1/dist/index.js"></script>
<bang-root theme="light">
  <bang-frame id="hello" at="0,0">
    <bang-title>Hello</bang-title>
    <bang-list step="1">
      <li>Frames sit on a canvas</li>
      <li>The camera stops where you tell it to</li>
    </bang-list>
  </bang-frame>
  <bang-frame id="more" at="1,0" tone="accent">
    <bang-title size="2xl">Next idea</bang-title>
  </bang-frame>
  <bang-path>
    <bang-stop frame="hello" steps="2"><bang-notes>Say hello</bang-notes></bang-stop>
    <bang-stop frame="more"></bang-stop>
    <bang-stop overview></bang-stop>
  </bang-path>
</bang-root>
```

`npx @bangerpage/cli init my-talk` で、CLI にひな形を書かせることもできます。

書いたら、発表のディレクトリで CLI を使います (Node 22 以上と Chrome が要ります)。

```
npx @bangerpage/cli preview       # 編集しながら自動で再読み込み
npx @bangerpage/cli snap          # 停止点ごとに 1920x1080 の PNG
npx @bangerpage/cli export --pdf  # 停止点ごとに 1 ページの PDF
```

もっと大きな例は `examples/showcase/index.html` (上の画像の発表) にあります。

## 発表する

| 操作 | 動き |
| --- | --- |
| 右矢印、Space、Page Down、Enter | 次の段か停止点へ |
| 左矢印、Backspace、Page Up | 前の段か停止点へ |
| Home / End | 最初 / 最後の停止点へ |
| `o` か Esc | キャンバス全体の見渡し |
| 見渡しでフレームをクリック | そのフレームへ移る |
| `p` | 発表者ノートのウィンドウ (観客のウィンドウと同期する。アドレスの `?sync=` で、同じ発表の別の窓と組が分かれる。もう一度 `p` を押すと、開いてあるウィンドウが前に出る。後から組に入ったウィンドウは、先にいたウィンドウの位置と言語に合わせる) |
| `f` | 全画面 |
| `l` | 次の言語へ (`languages` のある発表) |
| `m` | カメラの動きを smooth・swift・none の順に切り替える (その閲覧の間だけ) |
| `?` | キーボードの操作の一覧 (始めの 8 秒間、右下に案内が出る) |
| 左右にスワイプ | 次 / 前へ (タッチスクリーン) |
| 画面の左右 4 分の 1 をタップ | 前 / 次へ (タッチスクリーン)。リンク・ボタン・グラフの上のタップはそれ自身の動作が優先され、発表を別のページに埋め込んでいるときはそのページに任せる |
| マウスを上か左 / 下か右へすばやく大きく動かす | 次 / 前へ (マウスのドラッグを送るページめくり機) |

ページめくり機で一度めくると、それ以降は文字を選択できなくなり、マウスカーソルも隠れます。手でマウスを動かすと元に戻ります。

いまの位置は URL (`#stop=N&step=M`) に入るので、再読み込みしても、共有したリンクを開いても、同じ場所から始まります。

## 多言語の発表

1 つの発表に複数の言語を書けます。`bang-root` に使う言語を並べ (先頭が作者の言語です)、言語ごとの文を HTML の `lang` 属性で同じ場所の兄弟として並べます。フレーム・停止点・段・テーマは共通です。

```html
<bang-root languages="ja en">
  <bang-frame id="hello" at="0,0" crumb="なぜ" crumb-en="Why">
    <bang-title>
      <span lang="ja">めくらない発表</span>
      <span lang="en">Presentations that move</span>
    </bang-title>
    <bang-list step="1">
      <li lang="ja">フレームはキャンバスに並ぶ</li>
      <li lang="en">Frames sit on a canvas</li>
    </bang-list>
  </bang-frame>
  ...
</bang-root>
```

`lang` を付けた要素は、その言語を選んでいるときだけ表示されます。`lang` の無い要素はどの言語でも表示されます。言語は URL の `?lang=en`、ブラウザの言語設定、`languages` の先頭の順で決まります。発表中に `l` キーを押すと次の言語に切り替わり、発表者の窓と観客の窓が一緒に変わって、`?lang=` も更新されます。この書き方の発表は、ランタイムを `@bangerpage/core@0.2.0` 以降に固定してください。

`banger check` はすべての言語を描き、ある言語だけ `<li>` が足りないといった訳し忘れも知らせます。`banger snap` と `banger export --pdf` には `--lang <言語>|all` があります。

## フレームの入れ子 (beta)

`bang-frame` の直下に書いた `bang-frame` は、親のマスに置かれる子になります。親で全体の絵を見せ、子に 1 つずつ寄り、最後に親へ戻って結論を出せば、聞き手はそれぞれの話が全体のどこにあるかを見失いません。

![見出しを上に置いた親のフレームと、大きな label で名前を示した 3 つの子のフレーム](docs/images/nested-parent.png)

```html
<bang-frame id="moves" at="1,0" span="3,2">
  <bang-title size="2xl">Three moves, one build</bang-title>
  <bang-frame id="measure" at="0,1" label="Measure">...</bang-frame>
  <bang-frame id="cache" at="1,1" label="Cache">...</bang-frame>
  <bang-frame id="split" at="2,1" label="Split">...</bang-frame>
</bang-frame>
<bang-path>
  <bang-stop frame="moves" steps="0"></bang-stop>
  <bang-stop frame="measure"></bang-stop>
  <bang-stop frame="cache"></bang-stop>
  <bang-stop frame="split"></bang-stop>
  <bang-stop frame="moves" steps="1"></bang-stop>
</bang-path>
```

子の `at` と `span` は親のマスで数え、親は自分の中身を上端に詰めます。`label` は、カメラが親にあるあいだ子の名前を大きく示します。`banger check` は、子が親からはみ出したときと、親の中身を子が覆ったときに知らせます。英語と日本語の 2 言語で書いた発表の全体が `examples/nested/index.html` にあり、[banger.page/banger/nested](https://banger.page/banger/nested) でも見られます。この書き方の発表は、ランタイムを `@bangerpage/core@0.3.0` 以降に固定してください。

フレームの入れ子と `label` は beta です。確かめて支えている機能ですが、親が自分の中身を並べる方法は minor の版で変わることがあります。`format="map"` は実験的な機能で、見た目と属性はどの版でも変わることがあります。

## AI と書く

`skill/` は AI のための skill です。`SKILL.md` に手順と決まり、`reference/` にすべての要素・属性・型の例、`templates/starter.html` にひな形があります。skill の本文は日本語、要素の一覧は英語です。

Claude Code では、plugin として入れます。plugin は、リリースした版に合わせて更新されます。

```
/plugin marketplace add bangerpage/banger
/plugin install banger@bangerpage
```

skill は、発表を手元で見る・確かめる・書き出すのに CLI を使います。CLI も入れてください: `npm install -g @bangerpage/cli`。

CLI は、その版に合った skill を同梱しています。plugin の代わりに、CLI から skill を書き出すこともできます。

```
banger skill install             # ~/.claude/skills/banger に書く
banger skill install --project   # このプロジェクトだけなら ./.claude/skills/banger
banger skill pack                # banger-skill.zip に書く
```

CLI を更新した後に `banger skill install` をもう一度実行すると、skill も置き換わります。`banger` が書いていないディレクトリは、`--force` を付けない限り触りません。ほかの AI で使うときは、`--dir <path>` でその AI が skill を読む場所に書けます。`banger skill pack` は、Claude のアプリ (claude.ai か Claude Desktop) で使う zip を書きます。アプリの Skills の設定から、この zip をアップロードします。アプリの中では、AI は HTML を書けますが、CLI を動かせないことがあります。

skill を入れた AI は、停止点の並びで構成を合意してから `index.html` を書きます。書いたら `banger check` と `banger snap` で停止点をすべて確かめ、CLI の警告 (はみ出し、存在しないタグ、読みにくい色、描画に失敗した部品) を直します。

## 要素

| 要素 | 役割 |
| --- | --- |
| `bang-root` | 発表全体。テーマを選ぶ。 |
| `bang-frame` | キャンバスの上の 1920x1080 の領域。`at="列,行"` で置く。別の `bang-frame` の直下に書くと子になり、親のマスに置かれる。 |
| `bang-path`、`bang-stop` | カメラの停止点の順。フレーム、その一部 (`region`)、その中の 1 つの要素 (`focus`)、見渡し (`overview`) のいずれか。停止点の `window` で、ロードマップの時間の軸のどの期間を見せるかを選ぶ。 |
| `bang-title`、`bang-text`、`bang-list` | 見出し・段落・箇条書き。段階的に出せる。 |
| `bang-columns`、`bang-stack`、`bang-card` | レイアウト。 |
| `bang-stat`、`bang-chart`、`bang-image`、`bang-shape` | 大きな数字、グラフ、画像、矢印と印。棒グラフは棒を 1 本ずつ出し、選んだ 1 本を強調できる (`step-unit="point"`、`highlight-point`)。 |
| `bang-roadmap`、`bang-lane`、`bang-plan`、`bang-period` | ロードマップ。日付か番号の軸の上に、行ごとの予定を並べる。停止点の `window="2028-Q1"` や `window="2028-Q2/2028-Q3"` で、時間の軸だけが滑って伸び縮みし、行の名前と文字の大きさは変わらない。予定の中の詳細は、見せる期間が全体の半分以下のときに開く。 |
| `bang-code` | テーマの色で見せるコード。注目する行を段ごとに移せます。 |
| `bang-free` | 部品で描けない図のための、自由な HTML・CSS・SVG。 |
| `bang-pen` | 要素の id を指して重ねる、手書き風の丸・下線・矢印。 |
| `bang-bubble` | 吹き出し。しっぽが、話している要素まで届く。会話と考えごとの 2 種類で、形は楕円・角の丸い四角・叫びの 3 つ。 |
| `bang-notes` | 停止点の発表者ノート。 |
| `bang-theme` | JSON で書くカスタムテーマ。 |

属性と値の一覧は `skill/reference/components.md` にあります。

## パッケージ

- `packages/core` (`@bangerpage/core`): ランタイム (カスタム要素、カメラ、状態) とテーマ。
- `packages/cli` (`@bangerpage/cli`): `banger` コマンド (プレビュー、PNG、PDF の書き出し、テーマ) と、PDF の書き出しを呼べるライブラリ。
- `skill/`: AI のための skill (`SKILL.md`、要素の一覧、型の例、ひな形)。
- `examples/showcase`: 上の画像の発表。
- `examples/minimal`: 主な部品を使った小さな発表。
- `examples/nested`: 入れ子のフレームで全体の絵から各部分へ寄る、英語と日本語の発表。

`bang-root format="map"` にすると、フレームを地図のように並べます (地面、つながったフレームの間の道、まだ話していない場所にかかる霧)。実験的な機能で、見た目と属性はどの版でも変わることがあります。

## 詳しい説明

### 版とネットワーク

- ランタイムの URL には、版を正確に書きます (`@bangerpage/core@0.1.0`)。`@0` や `@0.1` のような範囲は書きません。ランタイムは分割したファイルを相対パスで読み込むので、範囲の指す版が変わると、古い入口をキャッシュしたページが壊れることがあります。版が `0.x` のあいだは、マイナーリリースで要素・属性・テーマのキーの名前が変わることがあります。版を固定した発表は、書いた版のまま動き続けます。動いている版は `customElements.get("bang-root").version` で分かります。
- `dist/standalone.js` は、同じランタイムを 1 つのファイルにまとめたものです (約 1.6 MB)。グラフのライブラリなど、後から読み込む部分も中に入っています。ランタイムがほかのファイルを相対パスで読み込めないところで使います。たとえば、ランタイムを発表の HTML の中に埋め込むときや、ランタイムを発表の隣に保存してオフラインで開くときです。それ以外では、最初に読み込む量が少ない `dist/index.js` を使います。banger.page に公開する発表には `dist/index.js` を書きます。
- CLI は、同梱した core で発表を描画します。発表が別の版を指しているときは警告を出します。発表は、その版に合った CLI で確かめてください。
- 発表を開くと、ランタイムを CDN から、フォントを Google Fonts (`fonts.googleapis.com` と `fonts.gstatic.com`) から読み込みます。そのためネットワークが要り、見る人のブラウザがそれらのホストに接続します。カスタムテーマでフォントを変えられますが (`fontsHref`)、既定のフォントも読み込まれます。

### カスタムテーマ

`bang-root` に `theme="custom"` を書き、子に JSON の script を持つ `bang-theme` を置きます。書かなかったキーは `base` (`light` か `dark`) の値になります。

```html
<bang-root theme="custom">
  <bang-theme>
    <script type="application/json">
      { "base": "dark", "paper": "#0F1B2D", "ink": "#F2F5FA", "signal": "#FFB000" }
    </script>
  </bang-theme>
  ...
</bang-root>
```

テーマでは、色とフォントのほかに、組版 (太さ・行間・字間)、地・表紙・帯のグラデーション、カードの影と角丸 (`cardShadow`、`cardRadius`)、accent のフレームの文字色 (`onSignal`) を決められます。キーの説明はすべて `skill/reference/themes.md` にあります。

同じ見た目を複数の発表で使うときは、`banger theme init` で `theme.json` を一度作り、発表ごとに `banger theme apply theme.json deck.html` を実行します。色のコントラストは描画のときに確かめられ、読みにくい組み合わせは `banger snap` が `warning:` の行で知らせます。

### CLI

- `banger init [dir] [--force]`: ひな形から `index.html` を `dir` (既定は今のディレクトリ) に書いて、発表を始めます。
- `banger unpack <元の HTML> <dir> [--min-bytes N] [--force]`: ほかで作った HTML のスライドを書き換える最初の段です。deck は作りません。元の HTML に埋め込まれた 2 KB 以上 (`--min-bytes` で変えられます) の画像・フォント・音声と動画 (`data:` URI) を `dir/images/`・`dir/fonts/`・`dir/media/` (ほかの種類は `dir/assets/`) に中身ごとに 1 つずつ取り出し、それを指す写し `dir/source.stripped.html` を書きます。写しはエージェントが読める大きさになります。元のファイルは変えず、既にあるファイルは `--force` を付けない限り上書きしません。`dir` の中にシンボリックリンクがあると、その先には書かずに止まります。この写しを、skill を入れたエージェントが `skill/reference/bangerize.md` の手順で deck に組み直します。
- `banger preview [file] [--port N] [--allow-host <名前>]`: 自動で再読み込みするプレビュー。`[file]` を省くと、`preview`・`snap`・`export` は今のディレクトリの `index.html` を使います。HTML の中のランタイムの URL は同梱の core から配るので、オフラインでも、公開前の版でも動きます。発表者の窓 (`p`) の上部に、ログイン中の banger.page のアカウントと、`index.html` を preview しているときはその deck の公開範囲・版・URL を出します。取得にトークンを使うのは preview のサーバーだけで、ブラウザには渡らず、オフラインでは出ません。サーバーは 127.0.0.1 で待ち受け、宛先が `127.0.0.1` か `localhost` の要求にだけ答えます。そのため、ほかのサイトが DNS rebinding で発表のフォルダを読むことはできません。`tailscale serve` などの proxy を通して見るときは、その名前を `--allow-host` で足します (アカウントの表示は、この PC からだけです)。`127.0.0.1` か `localhost` で開いたときは、名前が `.` で始まるファイルと `node_modules` を除く発表のフォルダの中のファイルを配り、シンボリックリンクは実体がそれらでないときだけ辿ります。`--allow-host` で足した名前で来た要求と、proxy が中継した要求 (`X-Forwarded-For`・`Forwarded`・`Tailscale-User-Login` などのヘッダが付いた要求。宛先が `127.0.0.1` でも同じです) は、共有として扱います。共有にはアカウントを見せず、入口のファイルと、`banger publish` がそのフォルダから送るファイルだけを配ります。`.bangerignore` で除外したもの、既定で送らない `banger snap` の出力、シンボリックリンクを通るもの、ディスク上の名前と大文字小文字が違うものは配りません。配らなかったファイルは stderr に `not shared` として一度ずつ出し、`.bangerignore` に誤りがある間は、共有には入口のファイルだけを配ります。プレビューでは、deck が Service Worker を登録しても残りません。登録の要求には、その登録を外す script を返します。
- `banger snap [file] [--stop N] [--step M|last] [--steps last|all] [--out path] [--out-dir dir] [--scale 1|2] [--lang <言語>|all] [--sheet] [--diff <前の版>] [--json]`: 状態を 1920x1080 の PNG に描きます。`--stop` を省くと、すべての停止点を最後の段で書きます。`--steps all` を付けると、途中の段もすべて書きます。`languages` のある発表では、`--lang <言語>` でその言語を、`--lang all` で言語ごとに `snap/<言語>/` へ書きます (省くと先頭の言語です。`--lang all` と `--out` は同時に使えません)。PNG は実行ごとにバイト単位で同じになるとは限りません。文字のアンチエイリアスが 1 ピクセルずれることがあるので、比べるときは許容幅を持たせてください (`--diff` が代わりにやります。下記)。`--sheet` を付けると停止点の PNG は書かず、すべての停止点 (`--steps all` なら段ごと) を縮小して、出力先の `sheet-01.png`、`sheet-02.png` ... に並べます (4 列、1 ページ 20 コマ。コマには `#7 intro step 2/3 ja` のようなラベルが付き、`--lang all` では `<out-dir>/<言語>/` に書きます)。数枚の画像で発表全体を見渡せます。描画に失敗した部品のあるコマは赤い枠と `failed` が付き、終了コードは 1 です。コマは小さいので、字や座標は読めません。それらは `snap --stop N` の画像で読みます。`--sheet` は `--stop`・`--step`・`--out`・`--scale` と同時に使えません。`--diff <前の版>` は、発表を描き直して、前の版と見た目が変わった停止点だけを示します。前の版は別の HTML ファイル、前回の `snap` のフォルダ、`git:<rev>` (`git:HEAD`、`git:main~3`。commit 済みの版) のどれかで指します。停止点は frame の id と、その frame の何番目かで対応づけるので、途中に 1 枚挿入しても以後はずれません (`snap` のフォルダには frame の id が無いので停止点番号で対応づけ、出力にそう書きます)。変わった所は `changed:` / `added:` / `removed:` の行 (変わった範囲の座標つき) と、`2 changed, 1 added, 0 removed, 37 unchanged` のような要約で示し、変わった停止点は 前 | 後 | 変更箇所の枠 の順に並べて、出力先の `diff-01.png` ... に書きます (変わった所が無ければ作りません)。`--json` は `{ items, summary, matchedBy, failed, images, baselineFailed, baselineMissingLanguages }` を出します。差があっても終了コードは変わりません。今の版の部品の描画の失敗、前の版に無い言語、1920x1080 でない `snap` のフォルダは 1 です。比べるのは、HTML と git の前の版ではチャンネルの差が 8 を超える所、`snap` のフォルダ (別の環境で撮りうる) では 48 を超える所だけで、連結した差が 6 画素に満たないものは数えません。そのため `#777` から `#555` のような色だけの変更は、`snap` のフォルダとの比較では見えません。`--diff` は `--sheet`・`--stop`・`--step`・`--out`・`--scale` と同時に使えず、`--json` は `--diff` が要ります。
- `banger time [file] [--slot <分>] [--json]`: 停止点・段の数と speaker notes (`bang-notes`) の量から、発表の長さを言語ごとに見積もり、枠と比べます。見積もりは測ったものではなく経験則です。日本語は 1 分 320 字、中国語は 270 字、韓国語は 300 字、ほかの言語は 140 語として読み (URL は数えません)、停止点ごとに 5 秒、段ごとに 2 秒の床を置き、範囲は前後 15% です。停止点・段の数、notes の量、分数と範囲、notes の無い停止点の数 (床だけで数えます)、最も長い停止点の上位 5 件 (削る候補) を出し、`--slot 30` を付けると 30 分との差 (超過か余裕) も出します。`languages` の無い発表は `<html lang>` の言語の速さで読みます。絵は撮らず、終了コードは常に 0 です (使い方の誤りは 2)。`--json` で同じ内容を `{ slotMinutes?, languages }` で出します。notes が台本でない (箇条書きの断片) と見積もりは短くなり、言語に notes が無いと別の言語の notes を数えます。
- `banger check [file] [--json]`: 画像を撮らずにすべての停止点を描画し、ランタイムが見つけた問題を一覧にします。フレームやカードからはみ出した中身、存在しない `bang-*` タグ、同じ格子に置いたフレーム、存在しないフレームを指す停止点、不正な属性の値、読みにくい色、描画に失敗した部品が対象です。`languages` のある発表ではすべての言語を描き、行の先頭に `[en] ` のように言語を付け、訳し忘れも知らせます。見出しが 1920x1080 の画面で 24px 未満に見える停止点 (たとえば `span` の大きい親フレーム) も知らせます。問題があれば終了コード 1 で終わります。`--json` は `{ ok, stops, warnings, failed, notes }` を出し、知らせることがあるときだけ `diagnostics` を足します。小さい本文、多すぎる子フレーム、空きマスの info と、直し方の候補が入り、機械で適用できる編集を持つのは `raise-size` だけです。読み込めなかった Web フォント (Google Fonts を通さないネットワークなど) は `note:` の行で出し、問題には数えません。そのときのレイアウトは、代わりのフォントで確かめています。停止点が 1 つも無い発表 (`bang-path` の中に `bang-stop` が無い) はエラーにします。`snap`・`export`・`time`・`publish` も同じです。
- `banger export [file] --pdf [--out path] [--steps last|all] [--lang <言語>|all]`: 停止点ごとに 1 ページの PDF を、ベクターの文字で書きます。`languages` のある発表では、`--lang <言語>` が `deck.<言語>.pdf`、`--lang all` が言語ごとの PDF を書きます (省くと先頭の言語を `deck.pdf` に書きます。`--lang all` と `--out` は同時に使えません)。
- `snap`・`check`・`export` は、発表の script が動くので、ヘッドレスの Chrome か Chromium を sandbox を有効にして開きます。sandbox を起動できない環境 (コンテナの中で root で動かすときなど) ではエラーで止まります。そのときは `BANGER_NO_SANDBOX=1` で sandbox を外せます。外すのは、信頼できる発表だけにしてください。
- `banger theme init [file] [--from <preset>] [--force]`: 同梱のプリセット (`signal`、`signal-dark`、`sunshine`、`midnight`) から `theme.json` を書きます。
- `banger theme apply <theme.json> <deck.html>`: テーマを発表に埋め込み、`theme="custom"` にします。何度実行しても結果は同じです。
- `banger skill install [--project | --dir <path>] [--force]`: この版の CLI に同梱した skill を `~/.claude/skills/banger` (または `./.claude/skills/banger`、`<path>`) に写します。
- `banger skill pack [--out <file>]`: 同梱した skill を zip に書きます (既定は `banger-skill.zip`)。zip の直下に `banger/` のフォルダを 1 つ置く、Claude のアプリにアップロードできる形です。
- `banger login [--profile <名前>] [--token <token>]`: [banger.page](https://banger.page) にログインします。ブラウザが開くので、ログインして CLI を許可すると、トークンが `~/.config/banger/credentials.json` (自分だけが読める) に置かれます。ブラウザが無い環境では、サイトの設定画面で作ったトークンを `--token` で渡します。`--profile <名前>` を付けると名前を付けて保存でき、自分のアカウントと組織のアカウントなど複数を同時に持てます。省くと `default` の profile です。保存済みの profile に別のアカウントでログインし直そうとすると、`banger logout --profile <名前>` をするまで拒否されます。`banger logout [--profile <名前>]` はその profile だけを消します。`--token` で渡したトークンと、同じトークンを別のログインも持っているときを除き、サイトでも取り消します。CI では代わりに `BANGER_TOKEN` を設定します。profile は `--profile` か `BANGER_PROFILE` で選びます (`--profile` が優先)。`BANGER_PROFILE` と `BANGER_TOKEN` は同時に設定できず、保存していない profile を選ぶとエラーになります (`default` には落ちません)。profile を使い始めたら、すべての環境の `banger` を 0.5.0 以上に揃えてください。古い版の `banger login` / `banger logout` は項目ごと上書き・削除して、名前付きの profile をすべて消します。 ブラウザのログインで、サイトがトークンを発行した後に失敗したとき (アカウントを確かめられない、保存済みとは別のアカウント、保存の失敗) は、新しいトークンを取り消します。同じ profile に同じアカウントでログインし直すと、新しいトークンを保存した後で、前のブラウザログインのトークンを取り消します (同じトークンを別のログインが持っているときは取り消しません。`--token` で渡したトークンは取り消しません)。`credentials.json` が読めないときの `banger logout` は、削除せず、同じ場所へ `credentials.json.corrupt-<UTC 時刻>` として移し、トークンは取り消されておらずそのファイルに残っていることを伝えます。`BANGER_HOST` は origin として読みます。小文字にし、既定のポート (`:443`・`:80`) と末尾の `/` を落とし、ユーザー名・クエリ・フラグメントを含む値は使い方の誤り (exit 2) です。以前の版が別の表記で保存したログインや発表の記録は、その表記のまま使い続けます。2 つの `banger` が同時に `credentials.json` を変えるときは、`credentials.json.lock` で順番を待ちます (5 秒待っても取れなければ、ロックのパスを出して exit 2。10 秒より古いロックは残りかすとして引き継ぎます)。
- `banger whoami [--profile <名前>]`: 次の publish が使うアカウントを banger.page に問い合わせ、サイト、トークンの出どころ (`profile <名前>` か `BANGER_TOKEN`)、`@ユーザー名` を出します。トークンが受け付けられないときはそう出ます。`banger profiles` は保存したログイン (サイト、名前、アカウント) をサイトに問い合わせずに一覧し、トークンは出しません。
- `banger publish [dir] [--slug <slug>] [--title <title>] [--visibility public|unlisted] [--strict] [--skip-check] [--dry-run] [--profile <名前>] [--update] [--base-version <n>]`: `dir` (既定は今のディレクトリ) の発表に `banger check` をかけてから、`index.html` と、その隣にある banger.page が受け付けるファイル (画像、フォント、動画、JSON、CSS、JS (`.js`・`.mjs`)、`deck.pdf`。ドットファイルと `node_modules` は送らない) を送って公開します。slug の既定はディレクトリ名です。slug と URL は `.banger/deck.json` に残るので、次の実行では同じ発表を更新します。最初の行に送り先のアカウントが出ます (`publishing to <サイト> as @<ユーザー名> (profile <名前>)`。`--dry-run` でも出ます)。slug はアカウントごとに別なので、同じディレクトリを別のアカウントへ publish すると、そのアカウントの別の発表になり、次の実行からは実行したアカウントの発表を更新します。記録は `.banger/deck.json` にアカウントごとに残ります。このディレクトリにそのアカウントの記録が無いとき (新しい clone や、0.4.x でアカウントを入れ替えて publish したディレクトリ) は、`--update [--slug <slug>]` で、そのアカウント自身の同じ slug の発表を更新して記録します。新しく作ることはしません。check の警告は、`--strict` を付けない限り公開を止めません。描画に失敗した部品があるときは、必ず止めます。 banger.page は発表を sandbox の iframe で見せます。発表が読めるのは自分のファイル (と Google Fonts) だけで、iframe の埋め込みとフォームの送信はできません。自分から画面を開いたり移ったりしてはいけません。一覧は `skill/reference/publishing.md` にあります。送るファイルは次のとおりです。`banger snap` の出力 (`snap/stop-NNN-step-NNN.png`、`sheet-NN.png`、`diff-NN.png`。`snap/<言語>/` の中も) は既定で送らず、発表のフォルダの `.bangerignore` でさらに除外できます。書式は `.gitignore` の小さな部分集合です。空行は無視、行頭の `#` はコメント、`name` はどの深さでもその名前のファイルとフォルダ、途中か先頭に `/` を含む `assets/*.json`・`/notes.pdf` は発表のルートからの path、末尾の `/` はフォルダだけ、`*` は `/` 以外の任意の文字列、区切り全体が `**` ならフォルダの 0 個以上 (`x/**` は `x` の中)、先頭の `!` は再包含です (あとの規則が勝ちます。`.gitignore` と同じく、除外したフォルダの中のファイルは戻らないので、`docs/*` と `!docs/keep.pdf` のように書きます)。大文字小文字は区別します。ほかの記法 (`[ab]`・`?`・`\`) と、`index.html` を除外する規則は使い方の誤り (exit 2) です。受理する拡張子の外のファイルは `!` でも送れません。`banger publish --dry-run` は、API を呼ばずにアップロードの直前まで進み、送るファイルの一覧と、stderr に送らないファイルとその理由 (`not sent (.bangerignore line N: <pattern>)`、`not sent (generated by banger snap)`) を出します。送るが発表のどこにも名前が出てこないファイル (`notes.pdf` など) は `sent, but nothing in the deck mentions` と助言します。文字列の探索なので取りこぼしと誤検知があり、助言だけです。送らないが発表が名前を使っているファイルには `warning: not sent, but the deck mentions` が出て、`.bangerignore` に `!<path>` を書くと送れます。どちらも exit code を変えません (`--strict` でも)。文字列を連結して作る参照 (`'snap/' + name`) は見つけられないので、発表が使う画像は `snap/` に置かないか、`!snap/<名前>` を書いてください (`banger snap` の出力をすべて送り直すには `!snap/**` と書きます)。送るバイト列は 1 回だけ読んで固定し、検査の間にファイルが変わると、アップロードの前に exit 1 で止まります。 最後のリクエストの応答が失われたとき (通信断・タイムアウト・5xx・結果として読めない本文) は、結果が不明と出て exit 1 で終わります。同じコマンドをもう一度実行すると、サイトが保存済みなら新しい版を作らず、同じ版と同じ URL が出ます。試行ごとのキーを最後のリクエストの前に `.banger/deck.json` (`pending`) へ保存し、成功したら捨てているためです。内容 (ファイル・`--title`・`--visibility`・`--strict`) が変わったときと 24 時間たったときは使いません。ディレクトリ名から slug が作れない新規の発表 (`--slug` も無し) は、サイトがキーで照合できないので、サイトで発表の一覧を確かめるか、`--slug` を付けて実行してください。`published (version N): <url>` は記録の保存より先に出ます。記録の保存に失敗しても exit 0 で、次回は `banger publish --update --slug <slug>` (名前付きの profile なら `--profile <名前>` も) を使うよう出ます。publish のたびに、アップロードの前に、トークンの持ち主をサイトに問い合わせます。ログイン時に保存した名前と違うと警告を出します (保存した名前で記録した発表は引き続き更新され、記録はサイトが答えた名前で書かれます)。slug は 1〜64 文字の小文字・数字・ハイフンで、両端は英数字です (`a--b` も使えます)。`embed`・`og`・`v`・`versions`・`comments`・`edit`・`settings` は banger.page が予約していて、`--slug` にこれらか空の値を渡すと使い方の誤り (exit 2) です。ディレクトリ名が予約語になるときは slug が作れないものとして扱い、新規の発表は slug なしで作り、`--update` は `--slug` を求めます。HTML で送るのは `index.html` だけで、ほかの `.html` は送らないファイルとして出ます。パスは 512 文字までで `\` を含められません。どちらかに違反するファイルがあると、ほかの上限と同じく、ファイルを読む前に exit 1 で止まります。更新は発表のファイル一式を置き換えるので、`deck.pdf` を含めない更新は、次の版から PDF を消します。`--strict` が止めるのは、ローカルの `banger check` の警告だけです。サーバーにも送りますが、サーバーの検査が止めるのは errors だけで、warnings では止めません (読み込める外部の画像は、`banger check` の警告にもならず、サーバーも止めません)。更新の前に、`banger publish` は発表の状態をサイトに 1 回問い合わせます。共同編集者のいる発表は、更新がどの版を土台にするかを言う必要があります。このディレクトリが最後に公開した版 (`.banger/deck.json` の `version`) が発表の今の版と等しければ、その後に誰も公開していないので、その版を `base_version` として送ります。誰かが公開していたとき、このディレクトリに記録が無いとき (別の端末や旧い記録)、サイトが今の版を答えないときは、何もアップロードせずに exit 1 で止まり、今の版を伝えます。サイトで発表を見てから、上書きするなら `--base-version <n>` を付けて実行し直してください。`--base-version <n>` はサイトに問い合わせずにその版を送ります。発表を新しく作る実行で付けると使い方の誤り (exit 2) で、共同編集者のいない発表では、今の版と違う版をサイトが拒否します (exit 1。今の版を伝えます)。答えが失われた後に同じコマンドを実行し直すと、同じ `base_version` と同じキーを送るので、同じ版に落ち着きます。共同編集者のいない発表は、今までどおり `base_version` なしで更新します。`.banger/deck.json` には、アカウントごとに `slug`・リンク・アカウントの `id`・最後に公開した `version` と、限定公開の発表の共有リンク (鍵を含みます) が入ります。リンクを知らせたくない人が読めるリポジトリにはコミットしないでください。記録の `id` が、サイトが今そのアカウントに返す `id` と違う記録 (別の人が同じ名前を取った) は使わず、警告を出します。`id` の無い記録は使い、次の公開で `id` を書き足します。限定公開の発表に共有リンクがまだ無いときは、成功の行に `no share link yet; create one for this unlisted deck in its settings on <サイト>` と出て、保存してあったリンクは消えます。
- `banger feedback new` / `banger feedback send <file> [--via gh|web|inbox] [--yes] [--dry-run]`: 完成した発表の経験を Banger に送ります。`new` は作業ツリーの外の一時ディレクトリに下書き (`feedback.md`) を作り、そのパスを表示します。`send` は、下書きに token や鍵・絶対パス・メールアドレス・この PC のアカウント名・文字を隠せる制御文字があると止まり (行番号と種類だけを出し、値は出しません)、そうでなければ最終の本文と送り先を表示して、確認の後にだけ送ります。`--via gh` は自分の `gh` のログインで `bangerpage/banger` に公開の GitHub issue を立て、`--via web` は本文を入れた issue の新規作成ページを開いて自分で登録し、`--via inbox` は banger.page の feedback inbox に匿名で送ります (Banger の maintainer だけが読みます。接続元の IP は受け口に見えます)。inbox が時間内に答えないか、id の無い答えを返したときは、届いている可能性があります。別の送り方に替える前に、同じコマンドをもう一度実行してください (同じ文は 1 通として扱われます)。`--yes` は `[y/N]` の確認だけを省くので、人が本文を読んだ後にだけ使います。`--dry-run` は何も送りません。

ターミナルで実行すると、CLI は 1 日に 1 回まで npm で新しい `@bangerpage/cli` を確かめ、次の実行で知らせます。この確認でコマンドが遅くなることはありません。`BANGER_NO_UPDATE_CHECK=1` で止められます (`CI` が設定されているときと、標準エラーがターミナルでないときも止まります)。

`banger skill install` で入れた skill (`~/.claude/skills/banger`、または作業ディレクトリの `.claude/skills/banger`) が CLI より古いときは、ターミナルでコマンドを実行すると、skill を更新するかを聞きます (Enter で更新します。断ると、CLI を更新するまで聞きません)。AI エージェントのシェルのように答える人がいないところでは、更新するコマンドを 1 行で知らせます。banger が書いたのではない skill のフォルダには触りません。`BANGER_NO_UPDATE_CHECK=1` と `CI` でもこの確認は止まります。

CLI は `playwright-core` で Chrome を動かします。ブラウザが見つからないときは、入れるためのコマンドを出して、終了コード 2 で終わります。

#### ライブラリとして使う

```ts
import { exportPdf } from "@bangerpage/cli";

const path = await exportPdf("deck.html", { steps: "last" });
```

`exportPdf` は、書いた PDF の絶対パスを返します。失敗すると `CliError` を投げ、その `exitCode` はコマンドとして実行したときの終了コードです (描画に失敗した発表は 1、入力の誤りは 2)。`onWarning` を渡すと、ランタイムの版の食い違いなどの警告を、標準エラーに書く代わりに受け取れます。

### 開発

```
pnpm install
pnpm gen         # テーマ、custom-elements.json、skill のファイルを作り直す
pnpm typecheck
pnpm build
pnpm test
pnpm -C packages/core exec playwright-core install chromium webkit   # e2e のために一度だけ
pnpm test:e2e
```

CLI と examples は `packages/*/dist` を読み込むので、pull した後は、このチェックアウトで試す前に `pnpm build` を実行してください。

生成したファイル (`skill/reference/components.md`、ひな形・例・CLI のテストの中のランタイムの URL) は commit します。部品の属性や JSDoc を変えたら `pnpm gen` を実行し、結果を commit します。CI は `pnpm gen:check` を実行します。

#### API の契約の例 (contract fixtures)

`packages/cli/test/contract/api-v1/` は、banger.page の `/api/v1` の契約の例を写したものです。元は platform の repo の `contract/api-v1/` にあります。`packages/cli/test/contract/source.json` に、写した platform の commit と、全ファイルの SHA-256 を記録しています。`pnpm test` は、写しが記録と一致していることを確かめ、CLI が流せる case をすべて再生します。`banger publish` が組む request は case と一致し、その client は response を読めなければなりません。写しは手で直しません。

更新するには、`pnpm contract:sync --from <platform の repo の checkout> --sha <commit>` を実行し、結果を commit します。commit は最新のものではなく、本番のサイトが動かしているものです。変わったときは platform の担当者が知らせます。

`packages/cli/test/contract/contract.test.ts` の `ERA` は、この CLI が送る request の形 (`cli-0.6`) の名前です。同じ era (と `any`) の case は鍵ごとに完全に比べ、別の era で固定された case は、CLI が送る内容に含まれていれば通ります。`ERA` を上げるのは、CLI が送る request の形が変わるとき (鍵の追加・削除・改名、別の path) だけで、リリースのたびには上げません。上げる前に、platform の担当者に新しい era の case の追加と、それを動かす本番の commit を頼みます。写しに `ERA` の case が無いと test は赤になります。その commit で `pnpm contract:sync` を実行します。

### リリース

`v<version>` の tag を push すると、CI (`.github/workflows/release.yml`) が 2 つのパッケージを公開します。

1. `CHANGELOG.md` に `## <version>` の節を足します。この節が GitHub の release の本文になります (`0.2.0-rc.1` のようなプレリリースは `## 0.2.0` の節を使います)。`packages/core/package.json` と `packages/cli/package.json` に同じ `version` を書き、`pnpm gen` (ひな形・例・README・テストの中のランタイムの URL を更新する) を実行して commit します。
2. その commit を push し、`ci` が通るのを待ちます。
3. その commit に `v<version>` の tag を付けて push します。リリースの workflow は、tag と 2 つの版が一致するかを確かめ、すべての確認をもう一度実行してから、npm の trusted publishing で core、cli の順に公開し (リポジトリに npm の token は置かない)、GitHub の release を作ります。

公開の前に、`verify` job が `build` の作った 2 つの tarball を空のディレクトリに Node 22 で導入し、その導入物から `banger --version`・`banger init`・`banger check`・`banger snap` を実行します。どれかが落ちれば何も公開しません。同じ確認は `node scripts/verify-packed.mjs <2 つの tarball を置いたディレクトリ>` で手元でも実行できます (Node 22 以上、npm、Chrome か Chromium が要ります)。

`publish` は、公開の前に package ごとに npm へ問い合わせます。npm に無い版は公開し、npm に同じ tarball (`sha512` の integrity が同じ) である版は飛ばします。それ以外は、何も公開せずに job を止め、理由をログに出します。npm に別の tarball である版がある場合と、npm に問い合わせられなかった場合 (回線断・5xx・401/403・429) です。止まったリリースをやり直すときは、Actions の画面でその run を開き、「Re-run failed jobs」を選びます。最初の attempt の tarball (保持 7 日) をそのまま使う想定で、すでに npm にある package は飛ばし、足りない方だけを公開します。「Re-run all jobs」は build からやり直します。build は再現できるようにしてあります (同じコミットからは同じ tarball になります) が、Node や pnpm の patch 版が変わると tarball のバイト列が変わることがあり、そのときは integrity の不一致で止まります。最初の attempt の tarball が見つからない、新しい tarball を上げられない (7 日が過ぎたときなど)、または integrity の不一致で止まる場合は、版を上げて tag を切り直します。

版に prerelease の部分がある版 (`0.2.0-rc.1`) は、npm の dist-tag `next` で公開し、GitHub でも prerelease の印を付けます。`npm install @bangerpage/cli` は最後の正式版を入れたままです。試すときは `npx @bangerpage/cli@next` を使うか、deck のランタイムを `@bangerpage/core@0.2.0-rc.1` に固定します。

trusted publishing は、パッケージごとに npmjs.com で一度だけ設定します。パッケージの設定で、GitHub のリポジトリ `bangerpage/banger` と workflow `release.yml` を trusted publisher として登録します。

## スポンサー

Banger は個人で開発・メンテナンスしています。役に立ったら、[GitHub Sponsors](https://github.com/sponsors/sotarok) での支援をご検討ください。いただいたご支援はメンテナンスと開発に使わせていただきます。

[![Sponsor](https://img.shields.io/badge/Sponsor-Banger-ea4aaa?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/sotarok)

## ライセンス

MIT。「Banger」という名前と Banger のロゴ (`examples/minimal/assets/banger-mark.svg` など) はライセンスの対象外です。あなたのプロジェクトが Banger である、または Banger に認められている、と思わせる使い方はできません。
