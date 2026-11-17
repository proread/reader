---
source: internallinks.epub
hash: 2827c53cba88e2c0
---


> これに対して、iBooksはMathMLの直接レンダリングを強化したようです。
[cite:2827c53cba88e2c0:b-4eec49cad9] <!-- pr:{"id":"a644e4","c":"yellow"} -->

> の一番上の数式では最初の()が上下に伸びすぎています。二つ目の数式では「・」が親文字と離れすぎです。この2点を除くと大体使えると思います。
> 
> 
> 
> (2) 図1･2 サンプル数式のiBooks3.0による表示２についても（）が上下に伸びすぎ
[cite:2827c53cba88e2c0:b-bce967d267] <!-- pr:{"id":"4452ae","c":"yellow"} -->

> これに対して、iBooksはMathMLの直接レンダリングを強化したようです。表1･1 メジャーなEPUBリーダのMathJaxサポートは、主要なEPUBリーダのMathMLレンダリングサポート状況です。
[cite:2827c53cba88e2c0:b-4eec49cad9] <!-- pr:{"id":"0047ca","c":"yellow"} -->

> ところでEPUB3仕様におけるitemref要素のlinear属性についての説明は次の2箇所にしかありません。
[cite:2827c53cba88e2c0:b-3f27812a40] <!-- pr:{"id":"5738ce","c":"yellow"} -->

> さらに linear="yes" とした版も用意しました。2種類のEPUB3を作成して、linear="no"とlinear="yes"でEPUBリーダの表示を比較した表を作成しました。やはり、EPUBリーダによって挙動がまちまちです。
> 
> 先日、電流協のEPUB研究会で、このことを報告しましたところ、参加者の方から次のようなコメントをいただきました。
> 
> ・linear="no" は本文のページとし
[cite:2827c53cba88e2c0:b-3f27812a40] <!-- pr:{"id":"e4289f","c":"yellow"} -->

> ある方から、EPUB2.0では、guide機能があって、guideに登録することでlinear="no"を指定したページにもジャンプできたが、EPUB3.0でguideが廃止されてしまったためlinear="no"を指定したページを表示する方法がリンクぐらいしかなくなっているという指摘がありました。
[cite:2827c53cba88e2c0:b-3f27812a40] <!-- pr:{"id":"d40713","c":"yellow"} -->

> (2) NAVとNCXと両方が存在するEPUB3をKindleGen(2.7)でmobiに変換すると、「移動」メニューの「表紙」と「最後のページ」の間に目次項目が表示されます。
> 
> (3) (1)、(2)からKindle Paperwhiteは、NCXの内容を「移動」の目次項目として表示していることがわかります。
> 
> (4) HTMLの目次[3](CAS-UBのKindl
[cite:2827c53cba88e2c0:b-dd2a0f6f2f] <!-- pr:{"id":"a514fa","c":"yellow"} -->

> (1) iBooks3.0、Kobo、ReadiumはNAVの目次を表示します。NCXの目次は必要としません。
[cite:2827c53cba88e2c0:b-6f93d433e5] <!-- pr:{"id":"878dde","c":"yellow"} -->

> Kindleは、カバー画像をmetaとitem要素の両方に指定することになっています。
> 
> カバー画像を、仮に、id="cover-id"、ファイル名="cover_image.jpg" とするとき、Kindle
[cite:2827c53cba88e2c0:b-224de0254e] <!-- pr:{"id":"e7f2c3","c":"yellow"} -->

> ややこしい話ですが、EPUB3にEPUB2形式のmetaがあっても特に害はないようなので、両方登録しておくEPUB2/EPUB3/Kindle KF8で共通になりますので都合が良いでしょう。
[cite:2827c53cba88e2c0:b-a52705b5fc] <!-- pr:{"id":"cfcf70","c":"yellow"} -->

> Recommended Specification 11 October 201
[cite:2827c53cba88e2c0:b-6f93d433e5] <!-- pr:{"id":"233003","c":"yellow"} -->

> CAS-UBのKindle生成メニューでは、EPUB3のNAV.xhtmlにスタイルシートを設定して、HTML形式の目次として作成し、先頭ページに登録します。
> 4 EPUBのベストプラクティス カバ
[cite:2827c53cba88e2c0:b-dd2a0f6f2f] <!-- pr:{"id":"ef9a20","c":"yellow"} -->

> 2 EPUBのベストプラクティス linear 属性の設定方法
[cite:2827c53cba88e2c0:b-4d4e056806] <!-- pr:{"id":"59fff9","c":"yellow"} -->
