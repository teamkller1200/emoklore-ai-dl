import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface RulebookSection {
  title: string;
  text: string;
}

const BASE_URL = 'https://emoklore.dicetous.com/rulebook/';
const PAGES: Array<[path: string, name: string]> = [
  ['', 'はじめに'],
  ['rulebook-player/', 'プレイヤー・セクション'],
  ['rulebook-dealer/', 'ディーラー・セクション'],
  ['rulebook-skill/', '技能一覧'],
  ['rulebook-emotions/', '共鳴感情'],
];

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };

function toText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->|<(script|style|svg|iframe)\b[\s\S]*?<\/\1>/g, '')
    .replace(/\s+/g, ' ')
    .replace(/<br\s*\/?>|<\/(?:p|li|dt|dd|tr|div|h[1-6])>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (whole, name: string) => ENTITIES[name] ?? whole)
    .replace(/ *\n[ \n]*/g, '\n')
    .replace(/ {2,}/g, ' ')
    .trim();
}

// 見出しごとに分ける。技能一覧は、技能名（id付きのdt）も見出しとして扱う
export function parseRulebookPage(html: string, pageName: string): RulebookSection[] {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(html)?.[1];
  if (!main) throw new Error(`「${pageName}」の本文が見つかりません。公式サイトの作りが変わった可能性があります`);
  const heads = [...main.matchAll(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>|<dt\b[^>]*\bid="[^>]*>([\s\S]*?)<\/dt>/g)];
  const path: string[] = [];
  return heads.flatMap((head, i) => {
    const name = toText(head[2] ?? head[3]!).replace(/\s+/g, ' ');
    if (name === '目次') return [];
    // h4は技能の特殊効果などの補足なので、技能名の下に置く
    const level = head[1] === '4' ? 5 : Number(head[1] ?? 4);
    path.length = Math.min(path.length, level);
    path[level] = name;
    const text = toText(main.slice(head.index + head[0].length, heads[i + 1]?.index));
    if (!text) return [];
    const names = path.filter((p, j) => p && !(j === 1 && p === pageName));
    return [{ title: [pageName, ...names].join(' > '), text }];
  });
}

export async function fetchRulebook(path: string): Promise<number> {
  const sections: RulebookSection[] = [];
  for (const [page, name] of PAGES) {
    const res = await fetch(BASE_URL + page);
    if (!res.ok) throw new Error(`${BASE_URL + page} を取得できません（HTTP ${res.status}）`);
    sections.push(...parseRulebookPage(await res.text(), name));
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(sections, null, 1));
  return sections.length;
}

export function loadRulebook(path: string): RulebookSection[] {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as RulebookSection[];
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return []; // まだ取得していない
    throw err;
  }
}

// ホストが `npm run rulebook` で1回実行する。本文はgitの対象外のdata/だけに置く（spec.md 1.2節）
if (import.meta.main) {
  const path = join(process.env.DATA_DIR ?? 'data', 'rulebook.json');
  console.log(`${await fetchRulebook(path)}節を ${path} に保存しました`);
}
