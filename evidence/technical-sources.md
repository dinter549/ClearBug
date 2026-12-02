> Публикационная выдержка: устаревшие служебные сведения исключены. См. evidence/publication-notes.md.

# Проверенные технические источники

Дата обращения: 2 декабря 2026.

- OpenAI developer quickstart: https://developers.openai.com/api/docs/quickstart — API используется серверным кодом, ключ не входит в браузерный клиент.
- Responses API: https://developers.openai.com/api/reference/resources/responses/methods/create — структура запроса, store, max_output_tokens и ответы output[].content[].text.
- Structured outputs: https://developers.openai.com/api/docs/guides/structured-outputs — JSON schema для результата; локальная проверка источников дополнительно обязательна.
- GPT-6.1 Terra: https://developers.openai.com/api/docs/models/gpt-6.1-terra — опубликованы ID gpt-6.1-terra, Responses API и structured outputs. Доступ конкретному аккаунту проверяется отдельно реальным запросом.
- Chrome scripting: https://developer.chrome.com/docs/extensions/reference/api/scripting — программное внедрение с scripting и activeTab, основная рамка по умолчанию.
- Chrome tabs: https://developer.chrome.com/docs/extensions/reference/api/tabs — activeTab выдаёт временные права после действия пользователя; captureVisibleTab снимает видимую область.
- Microsoft Learn CORS: https://learn.microsoft.com/en-us/aspnet/core/security/cors?view=aspnetcore-10.0 — получено реальным MCP, применено ограничение Origin; журнал в mcp/.

Документация задаёт интерфейсы и основания решений. Она не заменяет тестирование версии расширения, браузера и доступности модели.
