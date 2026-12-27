import { join } from 'node:path';
import { createAppServer } from './app.ts';

const HOST = process.env.HOST ?? '0.0.0.0';
const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), 'data');

const app = createAppServer({
  dbPath: join(DATA_DIR, 'emoklore.sqlite'),
  uploadsDir: join(DATA_DIR, 'uploads'),
  staticDir: join(process.cwd(), 'dist', 'client'),
  scenarioCatalogDir: process.env.SCENARIO_DIR ?? join(process.cwd(), 'scenarios'),
  ttsUrl: process.env.TTS_URL ?? 'http://127.0.0.1:8081/v1',
});

app.server.listen(PORT, HOST, () => {
  console.log(`emoklore-ai-dl server listening on http://${HOST}:${PORT}`);
});
