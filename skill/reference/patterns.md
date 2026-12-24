# パターン集

動く完全な断片だけを載せる。値は `components.md` の属性から選び、`style` 属性と色コードは書かない (`bang-free` の中の `<style>` の規則は、色をテーマの変数から取る限り書いてよい。色コードの例外はテーマ定義だけ。`reference/themes.md` を見る)。ランタイムの `<script type="module">` は `templates/starter.html` と同じ 1 行を使う。

## 比較を 2 列で見せる

左右に並べて違いを見せたいときは `bang-columns` に 2 つの子を置く。

```html
<bang-root theme="light">
  <bang-frame id="compare" at="0,0">
    <bang-title size="m">従来と新しいやり方</bang-title>
    <bang-columns ratio="1:1" gap="l">
      <bang-stack>
        <bang-text tone="muted">従来</bang-text>
        <bang-list><li>スライドを 1 枚ずつめくる</li><li>全体の位置が見えない</li></bang-list>
      </bang-stack>
      <bang-stack>
        <bang-text tone="accent">新しいやり方</bang-text>
        <bang-list><li>キャンバスを動いて見せる</li><li>俯瞰で全体に戻れる</li></bang-list>
      </bang-stack>
    </bang-columns>
  </bang-frame>
  <bang-path>
    <bang-stop frame="compare"><bang-notes>違いを順に話す</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## 数字を大きく見せる

1 つの数字を主役にするときは `bang-stat` を使い、補足は `label` に書く。

```html
<bang-root theme="light">
  <bang-frame id="number" at="0,0">
    <bang-stat value="1,200" label="members" size="2xl"></bang-stat>
    <bang-text tone="muted">コミュニティの参加者</bang-text>
  </bang-frame>
  <bang-path>
    <bang-stop frame="number"><bang-notes>人数を言う</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## 一言だけを画面いっぱいに見せる

覚えて帰ってほしい一言や、話の山場の数文字は、ほかの中身を置かずに `bang-title` の `size="3xl"` (全角で 1 行 8 字まで) か `size="4xl"` (同 5 字まで) で見せる。`tone="accent"` のフレームにすると、前後のフレームから際立つ。添える言葉があるときは `bang-stack` で包む。どのフレームでも使うと目立たなくなるので、1 つの発表で 1〜2 回にする。

```html
<bang-root theme="light">
  <bang-frame id="message" at="0,0" tone="accent">
    <bang-stack>
      <bang-title size="3xl">小さく出そう</bang-title>
      <bang-text>まずは、次の 1 回から</bang-text>
    </bang-stack>
  </bang-frame>
  <bang-path>
    <bang-stop frame="message"><bang-notes>ひと呼吸おいてから言う</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## 棒を 1 本ずつ出して強調する

1 つの系列の数を分類の順に 1 本ずつ出し、比べ終えたところで結論の 1 本を指すときは、`bang-chart` に `step="1"` と `step-unit="point"` を書く。軸の目盛りと棒の位置は最初から全部の棒を出したときと同じで、ステップ 0 は軸だけが見える。`highlight-point` に軸の分類名をそのまま (完全一致で) 書くと、全部の棒が出た次のステップでその棒が強調の色になり、棒の外側に置いた数字も同じ色で大きくなる。下の例は 1〜4 段目で棒が出て、5 段目で「2025年」を強調する。停止点の `steps` は省く (省けば強調まで進む。`steps="4"` と書くと強調の前で止まる)。強調する棒が 0 や短い値でも読めるよう、値のラベルは棒の外に置く。

```html
<bang-root theme="light">
  <bang-frame id="wait" at="0,0">
    <bang-title size="m">レビュー待ちの中央値 (時間)</bang-title>
    <bang-chart step="1" step-unit="point" highlight-point="2025年">
      <script type="application/json">
        {
          "xAxis": { "type": "category", "data": ["2022年", "2023年", "2024年", "2025年"] },
          "yAxis": { "type": "value" },
          "series": [{ "type": "bar", "data": [72, 40, 18, 4], "label": { "show": true, "position": "top" } }]
        }
      </script>
    </bang-chart>
  </bang-frame>
  <bang-path>
    <bang-stop frame="wait"><bang-notes>4 年分を順に出し、最後に 2025年 を指す</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

`step` を書かずに `highlight-point` だけを書くと、最初から全部の棒と強調が見える。対象は `bar` の系列 1 つと分類軸・値軸のグラフだけで、複数の系列、`stack`、`dataset` や、名前が軸に無い・同じ名前が 2 つある `highlight-point` は `banger check` が警告し、強調しない。

## グラフを系列ごとに見せる

系列を 1 本ずつ足して話したいときは `bang-chart` に `step` を書く。停止点の `steps` は省けば系列の数になる。

```html
<bang-root theme="light">
  <bang-frame id="chart" at="0,0">
    <bang-title size="m">利用者の推移</bang-title>
    <bang-chart step="1">
      <script type="application/json">
        {
          "legend": {},
          "xAxis": { "type": "category", "data": ["2024", "2025", "2026"] },
          "yAxis": { "type": "value" },
          "series": [
            { "type": "bar", "name": "日本", "data": [300, 500, 800] },
            { "type": "bar", "name": "海外", "data": [100, 200, 400] }
          ]
        }
      </script>
    </bang-chart>
  </bang-frame>
  <bang-path>
    <bang-stop frame="chart" steps="2"><bang-notes>日本、次に海外の順に出す</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## コードを段ごとに見せる

コードを見せて注目する行を移すときは `bang-code` を使う。本文は子の `<script type="text/plain">` に書き、`syntax` で言語を指す。`focus` は `|` で段を区切り、`step` は 1 つ目の段が出る step。注目の外の行は薄くなる。`add` と `del` は追加行と削除行に静的な印を付ける。色コードも `style` 属性も書かない。

```html
<bang-root theme="light">
  <bang-frame id="code" at="0,0">
    <bang-title size="m">足し算を関数に切り出す</bang-title>
    <bang-code syntax="typescript" numbers step="1" focus="1-2|4-6|8" add="4-6" del="8">
      <script type="text/plain">
        const a = 1;
        const b = 2;

        function sum(x: number, y: number) {
          return x + y;
        }

        console.log(a + b);
      </script>
    </bang-code>
  </bang-frame>
  <bang-path>
    <bang-stop frame="code"><bang-notes>変数、関数、呼び出しの順に注目する</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## 領域ズームと俯瞰で締める

細部へ寄ってから全体に戻す。`region` はフレームの `x,y,w,h` を 0 から 1 の割合で書く。

`span` で 2 マス以上にしたフレームは、停止点で全体を見せると 1 画面に縮んで文字が小さくなる (`span="2,1"` なら半分で、`xs` は読めない)。広いフレームは `region` の停止点で 1 画面ぶんずつ見せ、全体は最後の俯瞰だけにする。`banger check` は、全体を見せる停止点で見出しが 24px 未満に見えると警告し、`--json` の `diagnostics` の `use-region-stops` が `region` の停止点で見せることを勧める。

```html
<bang-root theme="light">
  <bang-frame id="detail" at="0,0">
    <bang-columns ratio="1:1">
      <bang-stat value="42" label="talks"></bang-stat>
      <bang-stat value="1,200" label="members"></bang-stat>
    </bang-columns>
  </bang-frame>
  <bang-frame id="close" at="1,0">
    <bang-title>ありがとうございました</bang-title>
  </bang-frame>
  <bang-path>
    <bang-stop frame="detail"><bang-notes>全体を見せる</bang-notes></bang-stop>
    <bang-stop frame="detail" region="0,0,0.5,1"><bang-notes>左の数字に寄る</bang-notes></bang-stop>
    <bang-stop frame="close"><bang-notes>締める</bang-notes></bang-stop>
    <bang-stop overview><bang-notes>俯瞰で振り返る</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## 寄って話す地図を入れ子で組む

親のフレームで全体の絵を見せ、その中の子に寄り、隣の子へ滑り、最後に親へ戻って結論を出す。親の `span="3,2"` の最上段のマスは見出し用に空け、子を下の段の 3 マスに置く。子の `at` は親のマスで数える。親の停止点では親がカメラに縮められるので、見出しは `xl` にする (既定の `l` は小さすぎて `banger check` が警告する)。

```html
<bang-root theme="light">
  <bang-frame id="whole" at="0,0" span="3,2">
    <bang-title size="xl">3 つの章で話します</bang-title>
    <bang-text data-step="1">結論: 順に寄ると、全体がつながって見えます</bang-text>
    <bang-frame id="why" at="0,1">
      <bang-title>なぜ</bang-title>
      <bang-text>始めた理由</bang-text>
    </bang-frame>
    <bang-frame id="how" at="1,1">
      <bang-title>どうやって</bang-title>
      <bang-text>進め方</bang-text>
    </bang-frame>
    <bang-frame id="next" at="2,1">
      <bang-title>これから</bang-title>
      <bang-text>次の一歩</bang-text>
    </bang-frame>
  </bang-frame>
  <bang-path>
    <bang-stop frame="whole" steps="0"><bang-notes>全体の絵を見せる</bang-notes></bang-stop>
    <bang-stop frame="why"><bang-notes>1 つ目に寄る</bang-notes></bang-stop>
    <bang-stop frame="how"><bang-notes>隣へ滑る</bang-notes></bang-stop>
    <bang-stop frame="next"><bang-notes>隣へ滑る</bang-notes></bang-stop>
    <bang-stop frame="whole" steps="1"><bang-notes>親に戻って結論を出す</bang-notes></bang-stop>
  </bang-path>
</bang-root>
```

## 表紙と章扉を地の色で区切る

表紙や章扉のフレームだけ地を変える。`tone="accent"` はテーマの強調色の地、`tone="inverse"` はテーマの本文の色の地になり、文字の色も読める色に変わる。色はテーマから決まるので、ここでも色コードは書かない。地を変えたフレームでは `tone="accent"` の文字も本文と同じ色になるので、強調は大きさで付ける。`tone="accent"` の地では、`tone="muted"` も読める濃さを保つためにほぼ本文の色になる。補足を弱めたいときは `size` を下げる。

```html
<bang-root theme="light">
  <bang-frame id="cover" at="0,0" tone="accent">
    <bang-stack>
      <bang-title size="2xl">めくらないプレゼン</bang-title>
      <bang-text tone="muted">Banger / 2026</bang-text>
    </bang-stack>
  </bang-frame>
  <bang-frame id="chapter" at="1,0" tone="inverse">
    <bang-stack>
      <bang-text tone="muted">Lv.1</bang-text>
      <bang-title size="2xl">数字を知る</bang-title>
    </bang-stack>
  </bang-frame>
  <bang-path>
    <bang-stop frame="cover"></bang-stop>
    <bang-stop frame="chapter"></bang-stop>
  </bang-path>
</bang-root>
```

## 表紙だけをグラデーションにする

表紙だけに斜めのグラデーションを掛けたいときは、`coverGradient` を持つカスタムテーマを作り、表紙のフレームに `ground="cover"` を書く。ほかのフレームは通常の地のまま。色コードは `bang-theme` の JSON だけに書く。

```html
<bang-root theme="custom">
  <bang-theme>
    <script type="application/json">
      {
        "paper": "#FFC800",
        "ink": "#141414",
        "signal": "#141414",
        "coverGradient": { "angle": 135, "colors": ["#FFFFFF", "#FFC800"] }
      }
    </script>
  </bang-theme>
  <bang-frame id="cover" at="0,0" ground="cover">
    <bang-title size="2xl">めくらないプレゼン</bang-title>
  </bang-frame>
  <bang-frame id="body" at="1,0">
    <bang-title size="m">本編</bang-title>
  </bang-frame>
  <bang-path>
    <bang-stop frame="cover"></bang-stop>
    <bang-stop frame="body"></bang-stop>
  </bang-path>
</bang-root>
```

## パンくずと影つきカードと帯で 1 章を組む

章の名前を左上の小さな行 (`crumb`) に置き、本文は `bang-card grow` で面にまとめ、まとめは `bang-card kind="band"` の帯に置く。`crumb` は上の余白に収まるので、本文の位置は動かない。横に並べたカードは `valign` を書かずに上寄せのままにし、並べる `bang-columns` を `align="stretch"` にして高さをそろえる。高さの違うカードをそれぞれ中央に寄せると、中身の縦の位置がカードごとにずれる。1 枚だけのカードの中身を縦中央に置くときは `valign="center"`、最初の子を上端・最後の子を下端に散らすときは `valign="spread"` を書く。`spread` が散らすのはカードの直下の子なので、中身を 1 つの `bang-stack` にまとめると効かない。帯は `bang-stack` が中身を中央や右に寄せていても、幅いっぱいに広がる。影は `cardShadow` を `"soft"` にしたカスタムテーマだけで出る。

```html
<bang-root theme="custom">
  <bang-theme>
    <script type="application/json">
      {
        "paper": "#FFC800",
        "surface": "#EEEEEE",
        "ink": "#141414",
        "signal": "#141414",
        "bandGradient": { "angle": 90, "colors": ["#FFFFFF", "#FFC800"] },
        "cardShadow": "soft"
      }
    </script>
  </bang-theme>
  <bang-frame id="lv2" at="0,0" crumb="Lv.2 お客さまと隣接組織を知る">
    <bang-title size="m">見出し</bang-title>
    <bang-card grow valign="center">
      <bang-text>カードの中の本文</bang-text>
    </bang-card>
  </bang-frame>
  <bang-frame id="points" at="1,0" crumb="Lv.2 まとめ">
    <bang-card kind="band">
      <bang-list><li>帯の中の箇条書き</li></bang-list>
    </bang-card>
  </bang-frame>
  <bang-path>
    <bang-stop frame="lv2"></bang-stop>
    <bang-stop frame="points"></bang-stop>
  </bang-path>
</bang-root>
```

## 文中の強調と入れ子の箇条書き

文中の強調は `<b>` (太字) と `<mark>` (マーカー)、引用や出典の原文の斜体は `<i>` だけを使う。属性は付けない (`id` は、1 語を `bang-pen` で指すときだけ付けてよい)。`<mark>` の色は、`highlight` を持つカスタムテーマで決まる。書かなければ強調色の 40% の半透明になる。入れ子の箇条書きは、親の `<li>` の直後に `<bang-list>` を置く。`<li>` の中には書かない (ブラウザが入れ子を壊す)。子は 1 段小さい文字と中抜きの丸で描かれる。親が `xs` や `s` で子が小さすぎるときは、子の `bang-list` に `size` を書く (親と同じ大きさにもできる)。段階表示では、子は直前の親の項目と一緒に出る。出典などのリンクは `<a href="https://...">` を文の中にそのまま書く。色は周りの文字に合い、下線が付く。banger.page で公開したときの開き方は `reference/publishing.md` の「リンクと画面の移動」にある。

```html
<bang-root>
  <bang-frame id="emph" at="0,0">
    <bang-title size="m">強みは<mark>専門性</mark>にある</bang-title>
    <bang-text>この数字は<b>去年の 2 倍</b>になった。</bang-text>
    <bang-list size="m">
      <li>エンジニアならではの<mark>専門性</mark></li>
      <!-- 入れ子は li の中ではなく、親の li の直後に置く -->
      <bang-list>
        <li>設計の判断を言葉にできる</li>
        <li>障害の原因を<b>数字</b>で話せる</li>
      </bang-list>
      <li>チームを越える視点</li>
    </bang-list>
  </bang-frame>
  <bang-path>
    <bang-stop frame="emph"></bang-stop>
  </bang-path>
</bang-root>
```

## 段に合わせて濃くする

説明が進むにつれて、今話している所だけを濃くしたいときは `data-lit` を使う。`data-lit="k-k"` は k 段目だけ濃く、前後は薄い。`bang-list` に `pending="fade"` を書くと、まだ出ていない項目が隠れずに薄く出て、自分の段で濃くなる。薄さは 0.5 で決まっていて、書き換えない。`data-lit` は `data-step` と同じ要素に書ける。`snap` と PDF は既定で最後の段の絵なので、今だけ濃い使い方では `--steps all` で全段を書き出す。

```html
<bang-root>
  <bang-frame id="focus" at="0,0">
    <bang-title size="m">3 つの手順</bang-title>
    <bang-list step="1" pending="fade" size="m">
      <li data-lit="1-1">下書きを書く</li>
      <li data-lit="2-2">見て直す</li>
      <li data-lit="3-3">配る</li>
    </bang-list>
    <bang-text data-lit="3">最後まで進むと、この文が濃くなる。</bang-text>
  </bang-frame>
  <bang-path>
    <bang-stop frame="focus"></bang-stop>
  </bang-path>
</bang-root>
```

## 要素の入り方と停止点の切り替えを選ぶ

`data-step` を付けた要素に `data-effect` を足すと、出るときに動く。見出し直下の本文は `rise`、左右から出す比較は `slide-left` と `slide-right`、数字や印は `pop` が合う。どれも書かなければフェードだけ。ある場面だけ切り替えで見せたいときは、その停止点に `motion="none"` を書く。着くカメラだけが切り替わり、ほかの停止点と段のフェードは変わらない。`snap` は既定で最後の段の絵なので、全段を見るときは `--steps all` を付ける。

```html
<bang-root>
  <bang-frame id="compare" at="0,0">
    <bang-title size="m">前と後</bang-title>
    <bang-text data-step="1" data-effect="slide-left">前: 手で並べる</bang-text>
    <bang-text data-step="2" data-effect="slide-right">後: 自動で整う</bang-text>
    <bang-text data-step="3" data-effect="pop">3 倍速い</bang-text>
  </bang-frame>
  <bang-frame id="next" at="1,0">
    <bang-title size="m">次へ</bang-title>
  </bang-frame>
  <bang-path>
    <bang-stop frame="compare"></bang-stop>
    <bang-stop frame="next" motion="none"></bang-stop>
  </bang-path>
</bang-root>
```

## 多言語で書く

`bang-root` に `languages` を書き、言語ごとの文を同じ場所の兄弟に並べる。見出しは `bang-title` の中の `<span lang>`、箇条書きは `<li lang>`、画像は `lang` を付けた `bang-image` を `lang` の無い `bang-stack` に包んで並べる。フレームの `crumb` は作者の言語を `crumb`、ほかの言語を `crumb-en` のように書く。notes は `bang-notes lang`。focus 停止点の `id` は `lang` の無い要素 (ここでは `bang-stack`) に付ける。

```html
<bang-root theme="light" languages="ja en">
  <bang-frame id="hello" at="0,0" crumb="なぜ" crumb-en="Why">
    <bang-title>
      <span lang="ja">めくらない発表</span>
      <span lang="en">Presentations that move</span>
    </bang-title>
    <bang-list step="1">
      <li lang="ja">フレームはキャンバスに並ぶ</li>
      <li lang="en">Frames sit on a canvas</li>
      <li lang="ja">カメラは停止点で止まる</li>
      <li lang="en">The camera stops at each stop</li>
    </bang-list>
    <bang-stack id="chart">
      <bang-image lang="ja" src="chart-ja.png" alt="売上の推移"></bang-image>
      <bang-image lang="en" src="chart-en.png" alt="Sales over time"></bang-image>
    </bang-stack>
  </bang-frame>
  <bang-path>
    <bang-stop frame="hello" focus="chart">
      <bang-notes lang="ja">図を見せて、推移を話す</bang-notes>
      <bang-notes lang="en">Show the chart and talk through the trend</bang-notes>
    </bang-stop>
  </bang-path>
</bang-root>
```

コメントの言葉が違うコードは、`lang` を付けた `bang-code` を `lang` の無い `bang-stack` に包んで並べる。コードの言語は `syntax` で、`lang` とは別に書く。

```html
<bang-stack>
  <bang-code lang="ja" syntax="typescript"><script type="text/plain">const n = 1; // 回数</script></bang-code>
  <bang-code lang="en" syntax="typescript"><script type="text/plain">const n = 1; // count</script></bang-code>
</bang-stack>
```

## 表紙の題名を上に、名前を下に置く

表紙で題名を上端、名前を下端に分けたいときは、フレームに `valign="spread"` を書き、題名のまとまりと名前のまとまりを 2 つの `bang-stack` にする。最初の子が上端、最後の子が下端に付く。`ground="cover"` は `coverGradient` を持つカスタムテーマで効く。

```html
<bang-root theme="custom">
  <bang-theme>
    <script type="application/json">
      {
        "paper": "#FFC800",
        "ink": "#141414",
        "signal": "#141414",
        "coverGradient": { "angle": 135, "colors": ["#FFFFFF", "#FFC800"] }
      }
    </script>
  </bang-theme>
  <bang-frame id="cover" at="0,0" ground="cover" valign="spread">
    <bang-stack>
      <bang-title size="2xl">めくらないプレゼン</bang-title>
      <bang-text>2026 年の発表</bang-text>
    </bang-stack>
    <bang-stack>
      <bang-text>山田 太郎</bang-text>
    </bang-stack>
  </bang-frame>
  <bang-path>
    <bang-stop frame="cover"></bang-stop>
  </bang-path>
</bang-root>
```

## ○ と ✖ で良し悪しを分ける

2 列の `bang-columns` の各列を `bang-stack` にし、先頭に `bang-shape` の `ok` (左) と `ng` (右) を置いて、その下に箇条書きを置く。`ng` は `tone="accent"` で目立たせる。

```html
<bang-root>
  <bang-frame id="goodbad" at="0,0">
    <bang-title size="m">良い書き方と悪い書き方</bang-title>
    <bang-columns ratio="1:1" gap="l">
      <bang-stack>
        <bang-shape kind="ok" size="xl"></bang-shape>
        <bang-list><li>1 枚に 1 つの主張</li><li>数字を大きく見せる</li></bang-list>
      </bang-stack>
      <bang-stack>
        <bang-shape kind="ng" tone="accent" size="xl"></bang-shape>
        <bang-list><li>1 枚に主張が 3 つ</li><li>小さい文字で埋める</li></bang-list>
      </bang-stack>
    </bang-columns>
  </bang-frame>
  <bang-path>
    <bang-stop frame="goodbad"></bang-stop>
  </bang-path>
</bang-root>
```

## 矢印でカードをつなぐ

`bang-stack align="center"` に `bang-card`、`bang-shape kind="arrow-down"`、`bang-card` を並べると、カードの間に太い灰色の矢印が入る。文の行頭の記号は、`bang-text` の中に `bang-shape` を置く。

```html
<bang-root>
  <bang-frame id="flow" at="0,0">
    <bang-title size="m">作業の流れ</bang-title>
    <bang-stack align="center">
      <bang-card><bang-text>下書きを書く</bang-text></bang-card>
      <bang-shape kind="arrow-down"></bang-shape>
      <bang-card><bang-text>見て直す</bang-text></bang-card>
      <bang-text><bang-shape kind="ng" tone="accent" size="s"></bang-shape> 直さずに配る</bang-text>
    </bang-stack>
  </bang-frame>
  <bang-path>
    <bang-stop frame="flow"></bang-stop>
  </bang-path>
</bang-root>
```

## 出典をカードの外に置く

引用はカードの中に `<i>` で書き、出典はカードの後ろ (フレームの直下) に小さい `bang-text` で置く。

```html
<bang-root>
  <bang-frame id="quote" at="0,0">
    <bang-title size="m">この言葉に学ぶ</bang-title>
    <bang-card grow>
      <bang-text size="l"><i>Simplicity is the ultimate sophistication.</i></bang-text>
    </bang-card>
    <bang-text size="xs" tone="muted">出典: 書名、著者名、2020 年</bang-text>
  </bang-frame>
  <bang-path>
    <bang-stop frame="quote"></bang-stop>
  </bang-path>
</bang-root>
```

## 地図を逃げ道で組む

部品に無い地図は `bang-free` の直下に `<style>` とルート要素を置いて組む。薄い箱の上に同じ位置の強調の箱を `grid-area: 1 / 1` で重ね、強調の箱に `data-step` を付けて順に出す (`data-step` は要素ごと出し入れするので、色を切り替えず重ねる)。流れの中の矢印は箱の中に `bang-shape` を置いてよい。

```html
<bang-root>
  <bang-frame id="map" at="0,0">
    <bang-title size="m">事業の構成</bang-title>
    <bang-free>
      <style>
        .map { display: grid; grid-template-columns: 1fr 160px 1fr 160px 1fr; align-items: center; }
        .cell { display: grid; }
        .box { grid-area: 1 / 1; border: 2px solid var(--bang-color-ink-muted); padding: 64px 16px; text-align: center; font-size: 40px; color: var(--bang-color-ink-muted); }
        .box.on { background: var(--bang-color-signal); border-color: var(--bang-color-signal); color: var(--bang-color-on-signal); }
        .link { border-top: 3px dotted var(--bang-color-ink-muted); }
      </style>
      <div class="map">
        <div class="cell"><div class="box">集める</div><div class="box on" data-step="1">集める</div></div>
        <div class="link"></div>
        <div class="cell"><div class="box">育てる</div><div class="box on" data-step="2">育てる</div></div>
        <div class="link"></div>
        <div class="cell"><div class="box">届ける</div><div class="box on" data-step="3">届ける</div></div>
      </div>
    </bang-free>
  </bang-frame>
  <bang-path>
    <bang-stop frame="map" steps="3"></bang-stop>
  </bang-path>
</bang-root>
```

## 対象を指して丸囲みと矢印を重ねる

要素を指す丸・下線・矢印は `bang-pen` を使う。`target` に指す要素の `id` を書き、座標は書かない。フレームの直下に置けば、タイトルの前でも後でもよい。`kind` は `circle` (既定)・`underline`・`arrow`、`data-step` で出す段を決める (対象より先の段にしない)。1 語を指すときは、その語を `<mark id="word">` で包む (`b` `i` `span` でもよい)。矢印はフレームの端までの余白が広い側から出る。矢印が他の文字にかかるときは `banger snap` で見て、`kind` を変えるか対象の周りを空ける。

```html
<bang-root>
  <bang-frame id="point" at="0,0">
    <bang-title size="m">直すと結果が変わる</bang-title>
    <bang-text size="m">いちばん効くのは <mark id="word">見て直す</mark> 時間。</bang-text>
    <bang-list size="m">
      <li id="item">下書きを書く</li>
      <li>配る</li>
    </bang-list>
    <bang-pen target="word" kind="circle" data-step="1"></bang-pen>
    <bang-pen target="item" kind="underline" data-step="1"></bang-pen>
  </bang-frame>
  <bang-path>
    <bang-stop frame="point" steps="1"></bang-stop>
  </bang-path>
</bang-root>
```

## 2 人の会話を吹き出しで見せる

話している人の画像に `id` を付け、`bang-bubble` の `from` でその `id` を指す。しっぽは画像の位置に合わせて描かれるので、画像を動かしても書き直さなくてよい。`at` は吹き出しの中心で、フレームの左上が原点の px。画像を四隅に置くときは `bang-free overlay` を使い、吹き出しはその後に書く。心の声は `kind="thought"` にする。叫ぶ台詞は `shape="shout"`、落ち着いた説明は `shape="round"` が合う。吹き出しと話し手が離れていてしっぽが長くなるときは、`tail="short"` で短い突起にする。

```html
<bang-root>
  <bang-frame id="talk" at="0,0">
    <bang-free overlay>
      <div>
        <img id="alice" src="images/alice.png" alt="Alice" style="position:absolute;left:40px;top:40px;width:400px">
        <img id="bob" src="images/bob.png" alt="Bob" style="position:absolute;left:1480px;top:640px;width:400px">
      </div>
    </bang-free>
    <bang-bubble from="alice" at="960,300"><bang-title size="l">自己紹介してください</bang-title></bang-bubble>
    <bang-bubble from="bob" at="860,780" kind="thought" data-step="1" data-effect="pop"><bang-title size="l">何を話そう…</bang-title></bang-bubble>
  </bang-frame>
  <bang-path>
    <bang-stop frame="talk" steps="1"></bang-stop>
  </bang-path>
</bang-root>
```

## 曲線の矢印と丸囲みを重ねる

`bang-pen` の `circle` / `underline` / `arrow` で足りない形のときだけ、この書き方を使う。他の内容の上に重ねるものは、フレームの最後の子に `bang-free overlay` を 1 つ置く。座標はフレームの左上が原点の px で、`banger snap` の画像で語の位置を読んで合わせる。`banger snap --sheet` の縮小画像は座標に使えないので、`snap --stop N` の画像で読む。楕円は `<ellipse>`、曲線は二次ベジエ (`M x0 y0 Q cx cy x2 y2`) の点線で描き、矢じりは `marker-end` で付ける。`marker` の `id` はデッキ内で一意にする。

二次ベジエの制御点は、始点 (x0, y0)、終点 (x2, y2)、曲げ量 h (px。進む向きの左側へ曲げるとき正) から求める。d = (x2 - x0, y2 - y0)、L = d の長さ、制御点 C = ((x0 + x2) / 2 + h * dy / L, (y0 + y2) / 2 - h * dx / L)。曲線の頂点は弦から h / 2 離れる。例えば (1500, 820) から (1180, 640)、h = 60 なら C = (1311, 782)。楕円は `rx` = 語の幅の半分 + 16、`ry` = 行の高さの半分 + 8 を目安にする。

```html
<bang-root>
  <bang-frame id="curve" at="0,0">
    <bang-title size="m">直すと結果が変わる</bang-title>
    <bang-list><li>下書きを書く</li><li>見て直す</li><li>配る</li></bang-list>
    <bang-free overlay>
      <style>
        .layer { position: relative; }
        svg { position: absolute; inset: 0; width: 100%; height: 100%; color: var(--bang-color-signal-text); }
        .ring { fill: none; stroke: var(--bang-color-signal-text); stroke-width: 4; }
        .arc { fill: none; stroke: var(--bang-color-signal-text); stroke-width: 4; stroke-dasharray: 2 12; stroke-linecap: round; }
        .note { position: absolute; left: 1180px; top: 800px; width: 560px; padding: 16px 24px; border: 1px solid var(--bang-color-line); background: var(--bang-color-surface); color: var(--bang-color-ink); font-size: 32px; }
      </style>
      <div class="layer">
        <svg viewBox="0 0 1920 1080">
          <defs>
            <marker id="tip" orient="auto" markerWidth="8" markerHeight="8" refX="6" refY="4"><path d="M0 0L8 4L0 8Z" fill="currentColor"></path></marker>
          </defs>
          <ellipse class="ring" cx="283" cy="127" rx="58" ry="38"></ellipse>
          <path class="arc" d="M 1170 840 Q 719 797 300 600" marker-end="url(#tip)"></path>
        </svg>
        <div class="note">見て直す時間を取ると、結果が変わる</div>
      </div>
    </bang-free>
  </bang-frame>
  <bang-path>
    <bang-stop frame="curve"></bang-stop>
  </bang-path>
</bang-root>
```

## 分岐を図で見せる

はい/いいえで道が分かれる流れは、`bang-free` の中に grid で組む。2 列の grid に、全幅の行 (`grid-column: 1 / -1`) で始まりの箱・つなぎの線・判断の箱・分かれの線を縦に積み、その下の 2 列に枝を置く。分かれの線は幅 50% の箱の上と左右の枠線で描くと、両端がちょうど 2 列の中央に来る。判断の箱は `clip-path` で六角形にする。枝に `data-step` を付けると、1 本ずつ出せる。

```html
<bang-root>
  <bang-frame id="branch" at="0,0">
    <bang-title size="m">取り消しの料金が決まるまで</bang-title>
    <bang-free>
      <style>
        .tree { display: grid; grid-template-columns: 1fr 1fr; justify-items: center; height: 100%; align-content: center; }
        .wide { grid-column: 1 / -1; }
        .box { padding: 20px 40px; border: 2px solid var(--bang-color-line-strong); border-radius: 8px; background: var(--bang-color-surface); color: var(--bang-color-ink); font-size: 32px; }
        .ask { padding: 24px 112px; clip-path: polygon(10% 0, 90% 0, 100% 50%, 90% 100%, 10% 100%, 0 50%); background: var(--bang-color-signal); color: var(--bang-color-on-signal); font-size: 36px; font-weight: 700; }
        .down { width: 3px; height: 40px; background: var(--bang-color-ink-muted); }
        .fork { width: 50%; height: 40px; border: 3px solid var(--bang-color-ink-muted); border-bottom: 0; }
        .side { display: flex; flex-direction: column; align-items: center; }
        .label { margin: 12px 0; color: var(--bang-color-ink-muted); font-size: 28px; font-weight: 700; }
        .end { border-color: var(--bang-color-signal-text); }
      </style>
      <div class="tree">
        <div class="wide box">運営が取り消しを登録する</div>
        <div class="wide down"></div>
        <div class="wide ask">料金は 0 円か?</div>
        <div class="wide fork"></div>
        <div class="side" data-step="1">
          <div class="label">はい</div>
          <div class="box end">「料金はかかりません」と出す</div>
        </div>
        <div class="side" data-step="2">
          <div class="label">いいえ</div>
          <div class="box">金額を確定してから知らせる</div>
        </div>
      </div>
    </bang-free>
  </bang-frame>
  <bang-path>
    <bang-stop frame="branch" steps="2"></bang-stop>
  </bang-path>
</bang-root>
```

## 時間に比例した帯で見せる

期間ごとに値が変わる様子 (料金の割合、工程など) は、長さを時間に比例させた帯にする。帯は grid の `fr` に時間の数をそのまま書き (下の例は 72 時間・24 時間・24 時間・24 時間)、上の目盛りも同じ単位の `fr` で区切る (目盛りの列の合計を帯の合計と同じ 144 にする)。目盛りの文字は `padding-top` で段違いにずらすと重ならない。最後の目盛り (終わりの時刻) は最後の列の右端に `justify-self: end` で置く。段階の色はテーマの色を `color-mix` で混ぜて作る。

```html
<bang-root>
  <bang-frame id="timeline" at="0,0">
    <bang-title size="m">開始が近いほど料金が上がる</bang-title>
    <bang-free>
      <style>
        .tl { display: grid; height: 100%; align-content: center; }
        .bar { display: grid; grid-template-columns: 72fr 24fr 24fr 24fr; }
        .marks { display: grid; grid-template-columns: 29fr 20fr 4fr 91fr; height: 240px; }
        .mark { grid-row: 1; border-left: 3px solid var(--bang-color-line-strong); padding: 0 16px; color: var(--bang-color-ink-muted); font-size: 28px; white-space: nowrap; }
        .mark:nth-child(1) { grid-column: 1; }
        .mark:nth-child(2) { grid-column: 2; padding-top: 56px; }
        .mark:nth-child(3) { grid-column: 3; padding-top: 112px; }
        .mark:nth-child(4) { grid-column: 4; padding-top: 168px; }
        .mark.last { grid-column: 4; justify-self: end; border-left: 0; border-right: 3px solid var(--bang-color-line-strong); }
        .seg { padding: 16px 8px; text-align: center; font-size: 28px; color: var(--bang-color-ink); }
        .seg b { display: block; font-size: 36px; }
        .p0 { background: var(--bang-color-surface); }
        .p30 { background: color-mix(in srgb, var(--bang-color-signal) 30%, var(--bang-color-surface)); }
        .p50 { background: color-mix(in srgb, var(--bang-color-signal) 55%, var(--bang-color-surface)); }
        .p100 { background: var(--bang-color-signal); color: var(--bang-color-on-signal); }
      </style>
      <div class="tl">
        <div class="marks">
          <div class="mark">打診 11/30</div>
          <div class="mark">リマインド</div>
          <div class="mark">リマインド</div>
          <div class="mark">回答期限 12/2</div>
          <div class="mark last">開始 12/7</div>
        </div>
        <div class="bar">
          <div class="seg p0"><b>0%</b>12/4 9:00 まで</div>
          <div class="seg p30" data-step="1"><b>30%</b>前々日</div>
          <div class="seg p50" data-step="2"><b>50%</b>前日</div>
          <div class="seg p100" data-step="3"><b>100%</b>当日</div>
        </div>
      </div>
    </bang-free>
  </bang-frame>
  <bang-path>
    <bang-stop frame="timeline" steps="3"></bang-stop>
  </bang-path>
</bang-root>
```

## 予定を並べて期間に寄る

1 年の計画を見せてから四半期に寄り、次の四半期へ移るときは `bang-roadmap` を使う。カメラで寄ると文字も大きくなって行の名前が画面の外に出るが、停止点の `window` で見せる期間を選ぶと、時間の軸だけが伸び縮みし、行の名前と文字の大きさは変わらない。`from` と `to` に全体の期間 (両端を含む) を書き、行を `bang-lane`、予定を `bang-plan` で書く。予定の中の `bang-plan` は詳細で、見せる期間が全体の半分以下のときだけ細い帯で出る。重なる予定は自動で段を分け、段はどの期間でも同じ。`window` は単位 (`2028-Q1`、`2028-03`、`2028`)、両端を含む `a/b`、`bang-period` の `id` のどれか。`window` の無い停止点は全体に戻る。同じフレームで `window` だけが違う停止点を続けて書いてよい。

```html
<bang-root languages="ja en">
  <bang-frame id="plan" at="0,0">
    <bang-title>2028 年の計画</bang-title>
    <bang-roadmap from="2028-01" to="2028-12">
      <bang-lane label="プロダクト" label-en="Product">
        <bang-plan from="2028-01" to="2028-03" label="土台" label-en="Foundation">
          <bang-plan from="2028-01-01" to="2028-02-05" label="設計" label-en="Design"></bang-plan>
          <bang-plan from="2028-02-06" to="2028-03-31" label="社内で試用" label-en="Internal trial"></bang-plan>
        </bang-plan>
        <bang-plan from="2028-04" to="2028-12" label="正式版" label-en="Release"></bang-plan>
      </bang-lane>
      <bang-lane label="営業" label-en="Sales">
        <bang-plan from="2028-02" to="2028-06" label="先行の 10 社" label-en="First 10 customers"></bang-plan>
      </bang-lane>
    </bang-roadmap>
  </bang-frame>
  <bang-path>
    <bang-stop frame="plan"></bang-stop>
    <bang-stop frame="plan" window="2028-Q1"></bang-stop>
    <bang-stop frame="plan" window="2028-Q2/2028-Q3"></bang-stop>
    <bang-stop frame="plan"></bang-stop>
  </bang-path>
</bang-root>
```

週や回のように番号で数える計画は、`from` と `to` に整数を書く。長さの違う区切りは `bang-period` で書き、`window` にその `id` を書くと区切りへ寄れる。目盛りの文字は `tick` に `{n}` を入れて書き、ほかの言語は `tick-en` のように書く。

```html
<bang-root languages="ja en">
  <bang-frame id="launch" at="0,0">
    <bang-title>発売までの 12 週</bang-title>
    <bang-roadmap from="1" to="12" tick="{n}週目" tick-en="Week {n}">
      <bang-period id="decide" from="1" to="4" label="決める" label-en="Decide"></bang-period>
      <bang-period id="make" from="5" to="9" label="作る" label-en="Make"></bang-period>
      <bang-period id="ship" from="10" to="12" label="届ける" label-en="Ship"></bang-period>
      <bang-lane label="商品" label-en="Product">
        <bang-plan from="1" to="4" label="味を決める" label-en="Pick the taste">
          <bang-plan from="1" to="2" label="豆を選ぶ" label-en="Choose beans"></bang-plan>
        </bang-plan>
        <bang-plan from="5" to="10" label="焙煎と袋詰め" label-en="Roast and pack"></bang-plan>
      </bang-lane>
      <bang-lane label="販売" label-en="Sales">
        <bang-plan from="4" to="9" label="お店と話す" label-en="Talk to shops"></bang-plan>
        <bang-plan from="10" to="12" label="発売" label-en="Launch"></bang-plan>
      </bang-lane>
    </bang-roadmap>
  </bang-frame>
  <bang-path>
    <bang-stop frame="launch"></bang-stop>
    <bang-stop frame="launch" window="decide"></bang-stop>
    <bang-stop frame="launch" window="make"></bang-stop>
    <bang-stop frame="launch" window="ship"></bang-stop>
  </bang-path>
</bang-root>
```

行や予定を順に出すときは `data-step`、話している予定だけを濃くするときは `data-lit` を `bang-lane` と `bang-plan` に書く。`bang-pen` と停止点の `focus` は `bang-roadmap` 自体に向け、行や予定には向けない。月の目盛りが約 21 年分を超える軸と、番号の目盛りが 256 個を超える軸では、期間の移動が滑らずに切り替わる。
