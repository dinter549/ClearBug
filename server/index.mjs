import path from 'node:path';
import { loadConfig, ROOT } from './config.mjs';
import { createApp } from './app.mjs';

try {
  try { process.loadEnvFile(path.join(ROOT, '.env')); }
  catch (error) { if (error.code !== 'ENOENT') throw new Error('Не удалось прочитать локальный .env.'); }
  const config = loadConfig();
  const server = createApp(config);
  server.on('error', () => {
    console.error('ClearBug: не удалось запустить локальный сервер. Проверьте порт и права доступа.');
    process.exitCode = 1;
  });
  server.listen(config.port, '127.0.0.1', () => {
    console.log(`ClearBug: http://127.0.0.1:${config.port}/demo/`);
    console.log(`Модель: ${config.model}. Ключ: ${config.key ? 'настроен' : 'не настроен'}. ID расширения: ${config.extensionId ? 'настроен' : 'не настроен'}.`);
    console.log('Ключ, тексты запросов и ответы модели в журнал не записываются.');
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => process.exit(0)));
} catch (error) {
  // Only startup validation errors constructed locally; never log .env contents or raw API errors.
  console.error(error.message.startsWith('Некорректн') || error.message.startsWith('При смене') || error.message.startsWith('Не удалось прочитать') ? error.message : 'ClearBug: ошибка настройки сервера.');
  process.exitCode = 1;
}
