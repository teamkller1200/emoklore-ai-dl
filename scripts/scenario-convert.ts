import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { convertScenarioSource, buildLlmConfigFromEnv } from '../src/server/scenario-convert.ts';
import { parseScenarioCatalogFile } from '../src/server/scenario-catalog.ts';

function usage(): void {
  console.error('使い方:');
  console.error('  node scripts/scenario-convert.ts <入力> --id <id> [--title <題名>] [--license <権利メモ>] [--out <出力>]');
  console.error('  node scripts/scenario-convert.ts --check <JSONファイルまたはディレクトリ>');
}

function checkPath(target: string): number {
  if (!existsSync(target)) {
    console.error(`見つかりません: ${target}`);
    return 1;
  }
  let failed = 0;
  const files = target.toLowerCase().endsWith('.json')
    ? [target]
    : readdirSync(target)
        .filter((name) => name.toLowerCase().endsWith('.json'))
        .sort()
        .map((name) => join(target, name));
  if (files.length === 0) {
    console.error(`JSONファイルがありません: ${target}`);
    return 1;
  }
  for (const file of files) {
    const result = parseScenarioCatalogFile(file);
    for (const error of result.errors) console.error(`${basename(file)}: ${error}`);
    for (const warning of result.warnings) console.error(`${basename(file)}: 警告: ${warning}`);
    if (!result.entry) failed++;
  }
  return failed > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  if (args.length === 0 || args.includes('--help') || args.includes('-h')) {
    usage();
    return args.length === 0 ? 1 : 0;
  }
  const checkIndex = args.indexOf('--check');
  if (checkIndex >= 0) {
    const target = args[checkIndex + 1];
    if (!target) {
      usage();
      return 1;
    }
    return checkPath(target);
  }

  const input = args[0];
  if (!input || input.startsWith('--')) {
    usage();
    return 1;
  }
  const opt = (name: string): string | undefined => {
    const index = args.indexOf(name);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const id = opt('--id');
  if (!id) {
    console.error('--id を指定してください');
    usage();
    return 1;
  }
  const out = opt('--out') ?? join(process.cwd(), 'scenarios', `${id}.json`);
  try {
    const runtime = buildLlmConfigFromEnv();
    const entry = await convertScenarioSource(input, {
      id,
      title: opt('--title'),
      licenseNote: opt('--license'),
      runtime,
    });
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(entry, null, 2)}\n`, 'utf8');
    console.log(`変換しました: ${out}（${entry.title} / NPC ${entry.npcs.length} / 場面 ${entry.scenes.length} / 怪異 ${entry.mysteries.length}）`);
    return 0;
  } catch (err) {
    console.error(`変換に失敗しました: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

main().then((code) => {
  process.exitCode = code;
});
