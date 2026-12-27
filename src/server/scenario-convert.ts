import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import type { LlmRuntimeConfig } from './ai/presets.ts';
import { draftScenarioFromText } from './ai/scenario-draft.ts';
import {
  SCENARIO_ID_PATTERN,
  validateScenarioCatalog,
  type ScenarioCatalogEntry,
} from './scenario-catalog.ts';

export async function extractScenarioText(filePath: string): Promise<string> {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.txt' || ext === '.md') {
    return readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  }
  if (ext !== '.pdf') {
    throw new Error(`対応していない拡張子です: ${ext || 'なし'}（.txt / .md / .pdf のみ）`);
  }
  const require = createRequire(import.meta.url);
  const pdfjsDir = join(require.resolve('pdfjs-dist/package.json'), '..');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(readFileSync(filePath));
  const doc = await pdfjs.getDocument({
    data,
    useSystemFonts: true,
    cMapUrl: `${join(pdfjsDir, 'cmaps')}/`,
    cMapPacked: true,
    standardFontDataUrl: `${join(pdfjsDir, 'standard_fonts')}/`,
  }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) {
      if ('str' in item) {
        text += item.str;
        if ('hasEOL' in item && item.hasEOL) text += '\n';
      }
    }
    pages.push(text.trim());
  }
  const text = pages.join('\n\n').trim();
  if (text.length < 200) {
    throw new Error('PDFから200文字以上抽出できませんでした（スキャン画像のPDFはOCR対象外です）');
  }
  return text;
}

export function buildLlmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmRuntimeConfig {
  const baseUrl = env.LLM_URL ?? 'http://127.0.0.1:47831/v1';
  const model = env.LLM_MODEL?.trim();
  if (!model) throw new Error('環境変数 LLM_MODEL を指定してください');
  return {
    id: 'scenario-convert',
    name: 'scenario-convert',
    baseUrl,
    apiKey: env.LLM_API_KEY ?? '',
    model,
    sampling: { temperature: 0.7, top_p: 0.5, top_k: 20, presence_penalty: 0 },
    extraBody: { reasoning_effort: 'none' },
    contextLength: 262144,
    supportsTools: false,
  };
}

export async function convertScenarioSource(
  inputPath: string,
  options: {
    id: string;
    title?: string;
    licenseNote?: string;
    runtime: LlmRuntimeConfig;
  },
): Promise<ScenarioCatalogEntry> {
  if (!SCENARIO_ID_PATTERN.test(options.id)) {
    throw new Error('id は英小文字・数字・ハイフン・アンダースコアだけで指定してください');
  }
  const body = await extractScenarioText(inputPath);
  if (!body.trim()) throw new Error('シナリオ本文が空です');
  const draft = await draftScenarioFromText(options.runtime, body, options.title?.trim() || options.id);
  const candidate = {
    schemaVersion: 1,
    id: options.id,
    title: options.title?.trim() || draft.title,
    summary: draft.summary,
    body,
    publicHandout: draft.publicHandout,
    secretHandouts: {},
    npcs: draft.npcs,
    scenes: draft.scenes,
    mysteries: draft.mysteries,
    customSkills: [],
    licenseNote: options.licenseNote ?? '',
  };
  const check = validateScenarioCatalog(candidate, options.id);
  if (!check.entry) throw new Error(`変換結果が検査に通りません: ${check.errors.join(' / ')}`);
  return check.entry;
}
