import { startApp } from './app.ts';

const app = await startApp();
console.log(`Krikbuzz Live on http://localhost:${app.port}`);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    setTimeout(() => process.exit(1), 8000).unref();
    void app.close().then(() => process.exit(0));
  });
}
