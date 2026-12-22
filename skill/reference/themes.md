# カスタムテーマ

発表の色とフォントを自分用に決めたいときに読む。色コードを書いてよい場所は、テーマ定義 (`bang-theme` の中の JSON) だけ。発表の本文 (`bang-title` や `bang-text` など) には色コードも `style` 属性も書かない。

## 書き方

`bang-root` に `theme="custom"` を書き、子に `bang-theme` を 1 つ置いて、中の `script type="application/json"` に JSON を書く。`bang-theme` は何も描かない。複数あるときは先頭の 1 つだけが使われる。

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

## キー

キーはすべて任意。書かなかった項目は土台 (`base`) の値になる。

- `base`: `light` または `dark` (既定 `light`)。
- 色の種: `paper` (地) `surface` (面) `ink` (本文) `inkMuted` (補足) `line` (罫線) `signal` (強調の塗り)。
- `onSignal`: `signal` の地 (`tone="accent"` のフレーム) の上の文字色。書かなければ #141414 と #FFFFFF のうち、見た目のコントラスト (APCA) が高いほうになる (既定のオレンジや鮮やかな赤の地では白、明るい黄色の地では黒)。3:1 を割ると警告が出る。4.5:1 に届かない色なら、accent のフレームには見出しと大きな文字だけを置く。 accent のフレームの中では、この色が `ink` と `signal` の値になる。フレームの中の `on-signal` は別の色に計算し直される (次の「tone のフレームの中の色の変数」)。
- `paperGradient`: フレームの地のグラデーション。`{ "angle": 135, "colors": ["#FFF6D6", "#FFC800"] }` のように、角度 (0〜360、既定 180 で上から下) と 2〜3 色を書く。
- `coverGradient`: 表紙用のグラデーション。`paperGradient` と同じ形で、`ground="cover"` を書いたフレームだけの地になる。
- `bandGradient`: 帯用のグラデーション。同じ形で、`<bang-card kind="band">` の地になる。
- `typography`: 太さ・行間・字間。次の「組版」を見る。
- `cardShadow`: `"none"` (既定)、`"soft"`、`"lift"` のいずれか。`soft` は `<bang-card>` の縁の内側に影、`lift` はカードが地から浮く影を付け、枠線を消す。
- `cardRadius`: `<bang-card>` の角丸。0〜64 の px の数。既定は 12。
- `highlight`: `#RGB` / `#RRGGBB` の 1 色。`<mark>` の蛍光ペンの色。書かなければ `signal` の 40% の半透明。次の「マーカー」を見る。
- フォント: `fontSans` `fontDisplay` `fontMono`。
- `fontsHref`: Google Fonts の css2 の URL。

未知のキーは警告されて無視される。

## 色

- 色は `#RGB` か `#RRGGBB` だけ。`rgb()` や色名は警告されて無視される。
- `line-strong` `signal-text` `focus` は種から計算で決まり、書けない。
- 種を変えなければ土台の手選びの値が使われるので、`signal` のひな形はそのまま `theme="light"` と同じ見た目になる。

## グラデーションの地

`paperGradient` を書くと、通常のフレームの地がグラデーションになる。地を単色より柔らかく見せたいときに使う。

- `paper` を書かなければ、グラデーションの 1 色目が `paper` になる。補足や強調の文字色は、グラデーションのどの色の上でも読めるように計算される。
- 本文と補足と強調色の濃さの差は、グラデーションのすべての色に対して確かめられ、足りなければ警告が出る。
- `tone="accent"` と `tone="inverse"` のフレームは単色のまま。`ground="cover"` と同時に書いたときも `tone` の地が優先され、警告が出る。
- 近い色どうし (地の色を少し明るくした色から地の色へ、など) にすると、文字の読みやすさを保ちやすい。
- `coverGradient` と `bandGradient` の色にも、同じ濃さの差の検査と文字色の計算が及ぶ。

各色が画面のどこに出るか:

| 種 | 出る場所 |
|---|---|
| `paper` | フレームの地 (`paperGradient` があればグラデーションの地) |
| `ink` | 本文と見出しの文字、グラフの 1 本目の系列 |
| `inkMuted` | `tone="muted"` の文字、グラフの 3 本目の系列 |
| `signal` | `tone="accent"` の文字とグラフの 2 本目の系列 (どちらも `signal` から作った `signal-text` で塗る) |
| `line` | 俯瞰と 16:9 の外側に見えるキャンバスの地、グラフの罫線 |
| `surface` | `bang-card` の地と枠の内側 |

## tone のフレームの中の色の変数

`tone="accent"` と `tone="inverse"` のフレームの中では、`var(--bang-color-*)` の値がフレームの地に合わせて入れ替わる。`bang-free` の中で変数を使うときは、変数の名前ではなく、この表の役目で選ぶ。地と同じ色は `paper`、地の上の文字は `ink` で書けば、どの tone でも読める。`var(--bang-color-*)` で使える名前は、この表のものと `focus` だけで、ほかの名前は値が無い。

| 変数 | 通常のフレーム | `tone="accent"` | `tone="inverse"` |
|---|---|---|---|
| `paper` | 地 | 強調色 (`signal`、フレームの地) | 本文の色 (`ink`、フレームの地) |
| `surface` | カードの面 | 地より少し明るい強調色 | 地より少し明るい本文の色 |
| `ink` | 本文の文字 | テーマの `onSignal` (既定は白) | テーマの `paper` |
| `ink-muted` | 補足の文字 | ほぼ `ink` と同じ (読める濃さを保つため) | 地に合わせた補足の色 |
| `line` / `line-strong` | 罫線 | 地に合わせた罫線 | 地に合わせた罫線 |
| `signal` | 強調の塗り | `ink` と同じ色 | 強調色のまま |
| `signal-text` | 強調の文字 | `ink` と同じ色 | 地の上で読める強調色 |
| `on-signal` | `signal` の上の文字 | `signal` (= `ink`) の上の文字なので、地の色に近い反対の色 (既定は黒) | 強調色の上の文字 |

- accent のフレームでは `signal` が文字の色になるので、強調色で塗った部分は地と区別できない。強調は大きさと太さで付ける。
- 通常のフレームで「強調色の地に `on-signal` の文字」と書いた部分は、accent のフレームの中では白の地に黒の文字になる。地の色のまま見せたい部分は `paper` の地に `ink` の文字で書く。

## 組版

`typography` で、本文と見出しの太さ・行間・字間を変える。title と stat が見出し (heading)、text と list が本文 (text)。キーはすべて任意で、書かなければ従来の値のまま。

- `weightText` `weightHeading`: 100 から 900 の 100 刻みの整数。
- `leadingText` `leadingHeading`: 行間の倍率 (0.8〜1.6)。各サイズの行間に掛けるので、サイズごとの階層は保たれる。
- `trackingText` `trackingHeading`: 字間 (em 単位、-0.1〜0.3)。見出しの既定は -0.03、本文の既定は 0。日本語の見出しは負の字間が仮名に合わないので、0 か少し正の値にする。
- 範囲外の値と未知のキーは、そのキーだけ警告されて無視される。
- 文中の `<b>` は周りより 1 段太い太さで描かれる (400 は 700、800 は 900)。`weightText` を 600 以上にするなら、`fontsHref` に 900 までの太さを要求する。
- 太さは `fontsHref` で読み込んだ太さに揃える。`fontSans` と `fontDisplay` の先頭のファミリが `fontsHref` でその太さを要求していないと警告が出る。`fontSans` と `fontDisplay` を書かないと、組み込みの書体の太さ (Noto Sans JP の 400 と 700、Bricolage Grotesque の 800) に限られる。太さを変えるときは `fontSans` / `fontDisplay` と `fontsHref` を書く。

```json
{
  "fontsHref": "https://fonts.googleapis.com/css2?family=M+PLUS+1:wght@100..900&display=swap",
  "fontSans": "\"M PLUS 1\", sans-serif",
  "fontDisplay": "\"M PLUS 1\", sans-serif",
  "typography": {
    "weightText": 400,
    "weightHeading": 800,
    "leadingText": 1,
    "leadingHeading": 1,
    "trackingText": 0,
    "trackingHeading": 0.04
  }
}
```

## 表紙と帯のグラデーション

`coverGradient` と `bandGradient` を書くと、表紙のフレームと帯の箱だけをグラデーションにできる。形は `paperGradient` と同じ。本文では属性で選ぶ。

- 表紙: フレームに `ground="cover"` を書くと、そのフレームの地が `coverGradient` になる。`coverGradient` が無いと通常の地のまま警告が出る。
- 帯: `<bang-card kind="band">` の地が `bandGradient` になる。枠線は出ない。`bandGradient` が無いと `surface` の地になり警告が出る。
- `tone="accent"` と `tone="inverse"` のフレームの中では、帯は `surface` の地になり警告が出る。tone が文字色を入れ替えるため、使わない。

```json
{
  "paper": "#FFC800",
  "ink": "#141414",
  "signal": "#141414",
  "coverGradient": { "angle": 135, "colors": ["#FFFFFF", "#FFC800"] },
  "bandGradient": { "angle": 90, "colors": ["#FFFFFF", "#FFC800"] }
}
```

## マーカー

文中の `<mark>` は、文字の下半分だけを色で塗る蛍光ペンで描かれる。文字色は周りの `tone` に関わらず `ink` のまま。折り返した行にも各行に帯が出る。

- 色は `highlight` で決める。書かなければ `signal` の 40% の半透明になる。
- `highlight` と `ink` の対比が 4.5:1 未満だと警告が出る。色は直されず、書いた色のまま描かれる。
- `tone="accent"` / `tone="inverse"` のフレームの中では、色の帯ではなく文字色の下線になる (地が `signal` / `ink` になり、薄い帯の上で文字が地と同化するため)。

```json
{ "paper": "#FFD83D", "ink": "#141414", "signal": "#C8260A", "highlight": "#FFF6B0" }
```

## 行間の目安

`leadingText` は `--bang-leading-<size>` (xs 1.6、s 1.5、m 1.35、l 1.1) に掛ける倍率で、1 が既定。既定の行間は広くない。

- 元の資料のような行送り (文字の高さの約 1.7 倍) にしたいときは、size s で `leadingText` を 1.15 にする。本文 36px の行送りが 54px から 62px になる。
- size m 以上は既定のまま。
- 詰めたいときは 0.9 前後にする。

## カードの影

`cardShadow` を `"soft"` にすると、`<bang-card>` (`kind="panel"`) の縁の内側に灰色のぼかしが出る。影の色は `ink` と `paper` の暗い方から計算され、色は書けない。`"none"` (既定) と未指定は影なし。帯 (`kind="band"`) には影が出ない。

```json
{ "paper": "#FFC800", "ink": "#141414", "signal": "#141414", "cardShadow": "soft" }
```

`cardShadow` を `"lift"` にすると、カードの下に影が落ち、地から浮いて見える。枠線は消える。影の色は `soft` と同じく `ink` と `paper` の暗い方から計算される。地が暗いテーマ (`base: "dark"` など) では影がほとんど見えないので、`surface` と `paper` の差でカードを見分けられるようにする。

`cardRadius` でカードの角丸を px で決める。`lift` と合わせるなら 16〜24 が目安。帯 (`kind="band"`) の角丸は変わらない。

```json
{ "cardShadow": "lift", "cardRadius": 24 }
```

## コントラスト

次の基準を割ると警告が出る。自動では直らず、書いた色のまま描画される。警告は `banger snap` の `warning:` 行に出る (`ready()` の警告と同じもの)。

- `ink` と `paper` が 4.5:1 以上。
- `inkMuted` と `paper` が 4.5:1 以上。
- `signal` と `paper` が 3:1 以上。

警告が出たら、種を直して `banger snap` で確かめる。

## フォント

- `fontSans` `fontDisplay` `fontMono` は CSS の font-family の並び。使える文字は、名前、引用符、カンマ、ハイフン、ピリオド、空白だけで、300 文字まで。末尾に generic family (`sans-serif` `serif` `monospace`) を入れる。
- 書体を読み込むときは `fontsHref` に Google Fonts の css2 の URL (`https://fonts.googleapis.com/css2?family=...`) を書く。パラメータは `family` と `display` だけ。他のホストの URL は警告されて無視される。
- `fontsHref` に書いたファミリ名を `fontSans` などの先頭に書く。書き出し (`snap` と `export`) は読み込み完了を待ってから撮る。
- `bang-free` の中の CSS では、`fontDisplay` を `var(--bang-font-display)`、`fontSans` を `var(--bang-font-sans)`、`fontMono` を `var(--bang-font-mono)` で使う。
- Google Fonts に無い書体 (買った書体、会社の書体など) は、woff2 を deck のフォルダの `fonts/` に置き、`fontFiles` に書く。下の「手元のフォント」を見る。
- 元の資料の書体が Google Fonts に無く、woff2 も手元に無いときは、同じ種類の書体で置き換える (丸ゴシックは Zen Maru Gothic か M PLUS Rounded 1c、角ゴシックは Noto Sans JP か M PLUS 1p、明朝は Noto Serif JP か Shippori Mincho)。字幅が変わるので、大きな文字ほど `banger snap` ではみ出しと折り返しを確かめ、大きさを詰める。置き換えた書体は人に伝える。

```json
{
  "fontsHref": "https://fonts.googleapis.com/css2?family=M+PLUS+1p:wght@400;700&display=swap",
  "fontSans": "\"M PLUS 1p\", sans-serif"
}
```

### 手元のフォント

`fontFiles` は、deck のフォルダに置いた woff2 の一覧 (16 個まで)。1 つの項目が、1 つのファミリの 1 つの太さ (可変フォントなら太さの幅) にあたる。

- `family`: `fontSans` などに書くファミリ名。文字、数字、空白、ハイフン、下線、ピリオドで 64 文字まで。
- `src`: HTML のファイルから見た相対パスで、`.woff2` で終わる (`"fonts/corp-sans-700.woff2"`)。URL、`..`、先頭の `/` は書けない。woff2 以外 (woff、ttf、otf) は banger.page が受け付けないので、woff2 に変換してから置く。
- `weight`: 100〜900 の数 (省略すると 400)。可変フォントは `[100, 900]` のように最小と最大を書く。
- `style`: `"normal"` (省略時) か `"italic"`。

```json
{
  "fontSans": "\"Corp Sans\", sans-serif",
  "fontDisplay": "\"Corp Sans\", sans-serif",
  "fontFiles": [
    { "family": "Corp Sans", "src": "fonts/corp-sans-400.woff2", "weight": 400 },
    { "family": "Corp Sans", "src": "fonts/corp-sans-800.woff2", "weight": 800 }
  ]
}
```

- `fontFiles` に書いたファミリ名を `fontSans` などの先頭に書く。`typography` の `weightText` と `weightHeading` は、そのファミリのファイルがある太さにする。無い太さは警告が出る。
- `banger check` と `snap` は全部のファイルの読み込みを待ってから描く。読めないファイル (パスの誤り、置き忘れ) は `banger check` の問題として、ファイル名つきで出る。
- `banger publish` は deck のフォルダごと送るので、`fonts/` のファイルも載る。1 ファイル 10 MB までなので、日本語の書体全体は超えることがある。CLI はフォントを削らない (サブセット化しない) ので、大きいときは使う文字だけに削ったファイルを人に用意してもらう。
- 公開した deck のファイルは、URL が分かれば誰でも取れる。Web フォントとして配信してよいライセンスの書体だけを置く。買った書体は、ライセンスが Web での利用を認めているかを人に確かめる。

## 色を提案するとき

利用者が色を指定しなくても、色を提案してよい。

1. 下の 4 つのひな形から、発表の性格に近いものを選んで始める。ゼロから色を作らない。
2. 変えたい種だけを書く。書かない種は土台の値になる。
3. 色コードは `bang-theme` の JSON だけに書く。本文には書かない。
4. `banger snap` で全停止点を見て、読めない箇所と警告がないことを確かめる。

## コマンド

- `banger theme init [file] [--from <preset>] [--force]`: ひな形から `theme.json` を作る。既定は `signal` で、ファイル名は `theme.json`。既存のファイルは `--force` が無いと上書きしない。
- `banger theme apply <theme.json> <deck.html>`: `theme.json` を検証して発表に埋め込む。`bang-root` を `theme="custom"` にし、`bang-theme` のブロックを挿入または置換する。2 回実行しても結果は同じ。テーマを直したら各発表に `apply` し直す。
- 警告 (未知のキー、コントラスト不足など) は `warning:` で stderr に出る。

## ひな形

4 つとも、種の色はコントラストの基準を満たし、警告は出ない。

### signal

Signal の既定。白に近い紙色の地に、橙の signal。迷ったらこれから始める。

```json
{
  "base": "light",
  "paper": "#F6F5F1",
  "surface": "#FFFFFF",
  "ink": "#141414",
  "inkMuted": "#55534E",
  "line": "#E2E0D9",
  "signal": "#FF4A1C",
  "fontSans": "\"Noto Sans JP\", system-ui, -apple-system, \"Hiragino Sans\", sans-serif",
  "fontDisplay": "\"Bricolage Grotesque\", \"Noto Sans JP\", system-ui, sans-serif",
  "fontMono": "\"JetBrains Mono\", ui-monospace, SFMono-Regular, Menlo, monospace"
}
```

### signal-dark

Signal の暗い版。ほぼ黒の地に、橙の signal。

```json
{
  "base": "dark",
  "paper": "#141414",
  "surface": "#1E1E1D",
  "ink": "#F6F5F1",
  "inkMuted": "#CFCBC2",
  "line": "#2E2D2B",
  "signal": "#FF4A1C",
  "fontSans": "\"Noto Sans JP\", system-ui, -apple-system, \"Hiragino Sans\", sans-serif",
  "fontDisplay": "\"Bricolage Grotesque\", \"Noto Sans JP\", system-ui, sans-serif",
  "fontMono": "\"JetBrains Mono\", ui-monospace, SFMono-Regular, Menlo, monospace"
}
```

### sunshine

黄色の明るいブランド地。濃い赤橙の signal。

```json
{
  "base": "light",
  "paper": "#FFD83D",
  "surface": "#FFE680",
  "ink": "#141414",
  "inkMuted": "#3D3A2E",
  "line": "#E5B800",
  "signal": "#C8260A",
  "fontSans": "\"Noto Sans JP\", system-ui, -apple-system, \"Hiragino Sans\", sans-serif",
  "fontDisplay": "\"Bricolage Grotesque\", \"Noto Sans JP\", system-ui, sans-serif",
  "fontMono": "\"JetBrains Mono\", ui-monospace, SFMono-Regular, Menlo, monospace"
}
```

### midnight

暗い紺の地に琥珀の signal。

```json
{
  "base": "dark",
  "paper": "#0F1B2D",
  "surface": "#172840",
  "ink": "#F2F5FA",
  "inkMuted": "#B8C4D6",
  "line": "#26384F",
  "signal": "#FFB000",
  "fontSans": "\"Noto Sans JP\", system-ui, -apple-system, \"Hiragino Sans\", sans-serif",
  "fontDisplay": "\"Bricolage Grotesque\", \"Noto Sans JP\", system-ui, sans-serif",
  "fontMono": "\"JetBrains Mono\", ui-monospace, SFMono-Regular, Menlo, monospace"
}
```
