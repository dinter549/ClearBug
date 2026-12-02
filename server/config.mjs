import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function number(env, key, fallback, min, max, integer = false) {
  const raw = env[key];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
    throw new Error(`Некорректная настройка ${key}.`);
  }
  return value;
}

export function loadConfig(env = process.env, root = ROOT) {
  const extensionId = (env.CLEARBUG_EXTENSION_ID || '').trim();
  if (extensionId && !/^[a-p]{32}$/.test(extensionId)) throw new Error('Некорректный CLEARBUG_EXTENSION_ID.');
  const model = (env.OPENAI_MODEL || 'gpt-6.1-terra').trim();
  if (!/^[a-zA-Z0-9._:-]{1,100}$/.test(model)) throw new Error('Некорректный OPENAI_MODEL.');
  return {
    root,
    port: number(env, 'CLEARBUG_PORT', 4318, 1024, 65535, true),
    key: (env.OPENAI_API_KEY || '').trim(),
    model,
    extensionId,
    origin: extensionId ? `chrome-extension://${extensionId}` : '',
    maxOutputTokens: number(env, 'OPENAI_MAX_OUTPUT_TOKENS', 2000, 256, 4000, true),
    demoPath: path.join(root, 'demo'),
    previewTtlMs: 180_000,
    timeoutMs: 45_000,
    bodyLimit: 65536,
  };
}
