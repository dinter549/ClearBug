import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ApiError, validateInput, makePayload, extractResult } from './protocol.mjs';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/;
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json; charset=utf-8' };

function sendJson(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}

function readJson(req, limit) {
  if (!/^application\/json(?:\s*;.*)?$/i.test(req.headers['content-type'] || '')) {
    throw new ApiError(415, 'JSON_REQUIRED', 'Принимается только application/json.');
  }
  if (Number(req.headers['content-length'] || 0) > limit) throw new ApiError(413, 'BODY_TOO_LARGE', 'Текстовый пакет превышает 64 КиБ. Сократите описание или число событий.');
  return new Promise((resolve, reject) => {
    let size = 0;
    let done = false;
    let chunks = [];
    req.on('data', chunk => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        chunks = [];
        reject(new ApiError(413, 'BODY_TOO_LARGE', 'Текстовый пакет превышает 64 КиБ. Сократите описание или число событий.'));
      } else chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new ApiError(400, 'INVALID_JSON', 'Некорректный JSON запроса.')); }
    });
    req.on('error', () => reject(new ApiError(400, 'REQUEST_INTERRUPTED', 'Запрос прерван.')));
  });
}

async function serveDemo(req, res, pathname, config) {
  let relative;
  try { relative = decodeURIComponent(pathname.slice('/demo/'.length)) || 'index.html'; }
  catch { throw new ApiError(400, 'INVALID_PATH', 'Некорректный путь.'); }
  if (relative.includes('\0') || relative.split(/[\\/]/).some(part => part.startsWith('.'))) throw new ApiError(404, 'NOT_FOUND', 'Страница не найдена.');
  const base = path.resolve(config.demoPath);
  const filename = path.resolve(base, relative);
  const contentType = mime[path.extname(filename)];
  if (!filename.startsWith(base + path.sep) || !contentType) throw new ApiError(404, 'NOT_FOUND', 'Страница не найдена.');
  try {
    const real = await fs.realpath(filename);
    if (!real.startsWith(await fs.realpath(base) + path.sep)) throw new ApiError(404, 'NOT_FOUND', 'Страница не найдена.');
    const data = await fs.readFile(real);
    res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(404, 'NOT_FOUND', 'Страница не найдена.');
  }
}

function safeUsage(body) {
  const usage = body?.usage;
  if (!usage || !['input_tokens', 'output_tokens', 'total_tokens'].every(key => Number.isSafeInteger(usage[key]) && usage[key] >= 0)) return null;
  return { input_tokens: usage.input_tokens, output_tokens: usage.output_tokens, total_tokens: usage.total_tokens };
}

async function responseJsonBounded(response, maxBytes = 512 * 1024) {
  if (!response.body) throw new ApiError(502, 'INVALID_MODEL_RESULT', 'Пустой ответ сервиса ИИ.');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new ApiError(502, 'INVALID_MODEL_RESULT', 'Слишком большой ответ сервиса ИИ.');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'INVALID_MODEL_RESULT', 'Сервис ИИ вернул некорректный ответ.');
  } finally { reader.releaseLock(); }
}

export function createApp(config, { fetchImpl = globalThis.fetch, now = () => Date.now() } = {}) {
  const previews = new Map();
  const server = http.createServer(async (req, res) => {
    try {
      const port = server.address()?.port || config.port;
      const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
      if (!hosts.has(req.headers.host)) throw new ApiError(403, 'HOST_DENIED', 'Разрешён только локальный адрес сервера ClearBug.');
      const url = new URL(req.url, `http://127.0.0.1:${port}`);
      if (url.pathname === '/' || url.pathname === '/demo') {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Метод не поддерживается.');
        res.writeHead(302, { Location: '/demo/', 'Cache-Control': 'no-store' }); res.end(); return;
      }
      if (url.pathname.startsWith('/demo/') && ['GET', 'HEAD'].includes(req.method)) {
        await serveDemo(req, res, url.pathname, config); return;
      }
      if (!url.pathname.startsWith('/api/')) throw new ApiError(404, 'NOT_FOUND', 'Ресурс не найден.');
      const origin = req.headers.origin || '';
      const health = url.pathname === '/api/health';
      if (health) {
        if (origin && !extensionOrigin.test(origin)) throw new ApiError(403, 'ORIGIN_DENIED', 'Запрос разрешён только расширению Chrome.');
      } else {
        if (!config.origin) throw new ApiError(503, 'EXTENSION_NOT_CONFIGURED', 'Заполните CLEARBUG_EXTENSION_ID в локальном .env и перезапустите сервер.');
        if (origin !== config.origin) throw new ApiError(403, 'ORIGIN_DENIED', 'ID расширения не совпадает с CLEARBUG_EXTENSION_ID в .env.');
      }
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': health ? 'GET, OPTIONS' : 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '60' });
        res.end(); return;
      }
      if (health && req.method === 'GET') {
        sendJson(res, 200, {
          ok: true, version: '0.1.0', model: config.model, keyConfigured: Boolean(config.key),
          extensionConfigured: Boolean(config.origin), originMatches: Boolean(origin && origin === config.origin),
          previewTtlSeconds: config.previewTtlMs / 1000, maxOutputTokens: config.maxOutputTokens,
        }); return;
      }
      if (req.method !== 'POST') throw new ApiError(405, 'METHOD_NOT_ALLOWED', 'Метод не поддерживается.');
      for (const [id, preview] of previews) if (preview.expiresAt <= now()) previews.delete(id);
      if (url.pathname === '/api/preview') {
        const input = validateInput(await readJson(req, config.bodyLimit));
        if (previews.size >= 100) throw new ApiError(429, 'TOO_MANY_PREVIEWS', 'Слишком много предпросмотров. Подождите три минуты.');
        const payload = makePayload(input, config);
        const previewId = randomUUID();
        const expiresAt = now() + config.previewTtlMs;
        previews.set(previewId, { input, payload, expiresAt });
        sendJson(res, 200, { previewId, payload, expiresAt }); return;
      }
      if (url.pathname === '/api/send') {
        const value = await readJson(req, config.bodyLimit);
        if (!value || Array.isArray(value) || Object.keys(value).length !== 2 || typeof value.previewId !== 'string' || value.confirmed !== true) {
          throw new ApiError(400, 'CONFIRMATION_REQUIRED', 'Отправка требует previewId и явного confirmed: true.');
        }
        const preview = previews.get(value.previewId);
        if (!preview) throw new ApiError(409, 'PREVIEW_EXPIRED', 'Предпросмотр истёк или уже использован. Создайте новый и подтвердите отправку.');
        if (!config.key) throw new ApiError(503, 'KEY_NOT_CONFIGURED', 'Добавьте OPENAI_API_KEY в локальный .env в корне ClearBug и перезапустите сервер. Ключ в расширение не вводится.');
        previews.delete(value.previewId); // Consume before any await: double-click cannot send twice.
        let response;
        let body;
        try {
          response = await fetchImpl(OPENAI_URL, {
            method: 'POST', headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(preview.payload), signal: AbortSignal.timeout(config.timeoutMs), redirect: 'error',
          });
          if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            const status = response.status;
            const messages = {
              400: 'OpenAI отклонил параметры запроса. Проверьте совместимость модели и Responses API.',
              401: 'OpenAI не принял ключ. Проверьте локальный .env.',
              403: 'Доступ к OpenAI или модели запрещён для этого проекта.',
              404: 'OpenAI не нашёл указанную модель. Проверьте OPENAI_MODEL и доступ проекта; автоматической замены модели нет.',
              429: 'OpenAI сообщил о лимите запросов или баланса. Автоматический повтор не выполнялся.',
            };
            throw new ApiError(502, `OPENAI_${status}`, messages[status] || 'OpenAI временно недоступен. Автоматический повтор не выполнялся.');
          }
          body = await responseJsonBounded(response);
        } catch (error) {
          if (error instanceof ApiError) throw error;
          throw new ApiError(502, 'OPENAI_CONNECTION', 'Не удалось получить ответ OpenAI: соединение, тайм-аут или запрет перенаправления. Автоматический повтор не выполнялся.');
        }
        const result = extractResult(body, preview.input);
        const requestId = response.headers.get('x-request-id');
        sendJson(res, 200, {
          result, usage: safeUsage(body), model: config.model,
          requestId: requestId && /^[a-zA-Z0-9_-]{1,150}$/.test(requestId) ? requestId : null,
        }); return;
      }
      throw new ApiError(404, 'NOT_FOUND', 'Ресурс не найден.');
    } catch (error) {
      if (res.writableEnded || res.destroyed) return;
      const safe = error instanceof ApiError ? error : new ApiError(500, 'INTERNAL_ERROR', 'Внутренняя ошибка локального сервера. Исходные данные не отправляйте повторно без нового предпросмотра.');
      sendJson(res, safe.status, { error: { code: safe.code, message: safe.message } });
    }
  });
  server.requestTimeout = 10_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;
  return server;
}
