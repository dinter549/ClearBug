// A snapshot is attached to each new session. Older reports used the defaults.
export function collectionOptions(input) {
  const v = input || {};
  const clicks = v.clicks !== false, errors = v.errors !== false;
  return {
    clicks, errors, environment: v.environment !== false,
    names: clicks && v.names === true,
    pathname: v.pathname === true,
    messages: errors && v.messages === true
  };
}

// Reject the entire value when it resembles a credential, contact, identifier,
// URL or multi-line trace. This is a conservative heuristic, not anonymisation.
const privateText = /@|(?:https?|file|data|blob|javascript|chrome-extension):|www\.|[?&#][^\s]*=|[\\/]|%[0-9a-f]{2}|-----BEGIN|bearer|basic\s+[a-z0-9+/]{8}|authorization|cookie|secret|(?:^|[^a-z])(?:pwd|otp|pin|jwt|auth|passwd)\b|token|password|passwd|passphrase|api[ _-]?key|session[ _-]?id|credential|private[ _-]?key|sk-|gh[pousr]_|парол|секрет|токен|ключ[а-я]*\s*[:=]|[a-z0-9_-]{20,}|[0-9a-f]{12,}|(?:\d[\s()+.-]*){6}|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/iu;
export function filteredText(value, max) {
  if (typeof value !== 'string' || value.length > max) return '';
  const text = value.normalize('NFKC').trim();
  if (text.length > max || privateText.test(text) || /[=<>]|(?:^|\s)at\s+\S+:\d+:\d+/i.test(text)) return '';
  return text.replace(/\s+/g,' ');
}

export function filteredPath(address) {
  try {
    const url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || url.pathname.length > 512) return '';
    const path = decodeURIComponent(url.pathname);
    if (path.normalize('NFKC') !== path || /%2f/i.test(url.pathname)) return '';
    if (path.length > 160 || path.includes('//')) return '';
    // A single dubious component discards the whole path, never join nonadjacent routes.
    for (const part of path.split('/').filter(Boolean)) {
      if (!/^[\p{L}][\p{L}\d._~-]{0,47}$/u.test(part) ||
          /(?:reset|recovery|invite|verify|auth|access|login|magic|confirm|session|share|pin|otp|code|users?|profiles?|accounts?)(?:[._~-]|$)/i.test(part) ||
          /\d{4}|[a-f\d]{8,}/i.test(part) || !filteredText(part,48)) return '';
    }
    return path;
  } catch { return ''; }
}

export function extraEvidence(event, settings) {
  const options = collectionOptions(settings);
  if (event.type === 'click' && options.names && ['button','link'].includes(event.control)) {
    const name = filteredText(event.name,80);
    if (name) return {control:event.control, name};
  }
  if (event.type === 'error' && options.messages) {
    const message = filteredText(event.message,240);
    if (message) return {message};
  }
  return {};
}

export function addressInfo(session) {
  if (session.pathname) return session.origin + session.pathname;
  return session.origin;
}

export function coverage(session) {
  const s = collectionOptions(session.options);
  const path = session.pathname ? 'Путь сохранён на момент начала сбора.' :
    s.pathname ? 'Путь опущен фильтром.' : 'Сбор пути выключен.';
  const enabled = [
    s.clicks && 'клики', s.names && 'подписи кнопок и ссылок',
    s.errors && 'сигналы ошибок', s.messages && 'текст ошибок', s.environment && 'окружение'
  ].filter(Boolean);
  return path+' Параметры запроса и фрагмент исключены. '+(enabled.length?'Включены '+enabled.join(', ')+'.':'События и окружение отключены.')+
    ' Текст со страницы может быть неполным. Подпись элемента не доказывает результат действия. Сообщение ошибки не доказывает её причину.';
}
