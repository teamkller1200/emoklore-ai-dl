import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRulebookPage } from './rulebook.ts';

test('parseRulebookPage: 見出しと技能名で分け、上位の見出しを節名に含める', () => {
  const html = `<nav><h1>メニュー</h1></nav><main class="x">
    <h1>架空の章</h1><p>章の&amp;説明<br />2行目</p>
    <h1>目次</h1><ul><li>飛ばす</li></ul>
    <h2>系統A</h2>
    <dl><dt class="indet" id="a">〈技能A〉</dt><dd>技能Aの
      説明</dd></dl><h4>特殊効果</h4><p>効果の説明</p>
    <dl><dt>用語</dt><dd>見出しにしない</dd></dl>
    <dl><dt id="b">〈技能B〉</dt><dd>技能Bの説明</dd></dl>
    <h2>系統B</h2><script>x()</script><p>系統Bの説明</p></main><footer>フッター</footer>`;
  assert.deepEqual(parseRulebookPage(html, '架空の章'), [
    { title: '架空の章', text: '章の&説明\n2行目' },
    { title: '架空の章 > 系統A > 〈技能A〉', text: '技能Aの 説明' },
    { title: '架空の章 > 系統A > 〈技能A〉 > 特殊効果', text: '効果の説明\n用語\n見出しにしない' },
    { title: '架空の章 > 系統A > 〈技能B〉', text: '技能Bの説明' },
    { title: '架空の章 > 系統B', text: '系統Bの説明' },
  ]);
  assert.throws(() => parseRulebookPage('<html></html>', '架空の章'), /本文が見つかりません/);
});
