// AI 服务层：统一请求后端 /api/ai。
//
// 重要：浏览器里不再存任何 API Key。Key 只存在于 Vercel 的服务端环境变量，
// 前端只发「要分析什么」，服务端负责调模型并返回结果。

export interface AIStreamCallbacks {
  onChunk: (text: string) => void;
  onDone: () => void;
  onError: (error: Error) => void;
}

interface AIErrorBody {
  code?: string;
  message?: string;
}

/** 统一从 /api/ai 的 JSON 错误响应里取人话 */
async function readError(resp: Response): Promise<Error> {
  let body: AIErrorBody = {};
  try {
    body = await resp.json();
  } catch {
    try {
      const text = await resp.text();
      if (text) body = { message: text.slice(0, 120) };
    } catch {
      /* ignore */
    }
  }
  // 代理/后端没起来时拿到的是非 JSON 的 5xx，给一句更准确的提示
  const msg = body.code
    ? body.message || `AI 服务返回错误（${resp.status}）`
    : resp.status >= 500
      ? 'AI 服务连不上：本地开发请先启动 node dev-api.mjs，线上请确认已配置 AI_API_KEY'
      : `AI 服务返回错误（${resp.status}）`;
  const err = new Error(msg);
  (err as any).code = body.code || 'UNKNOWN';
  (err as any).status = resp.status;
  return err;
}

/**
 * 生成书籍信息（流式）。
 * 所有 prompt 都在服务端，前端只告诉它书名和作者。
 */
export async function streamBookInfo(
  title: string,
  author: string,
  callbacks: AIStreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  let resp: Response;
  try {
    resp = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'book-info', payload: { title, author } }),
      signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return;
    callbacks.onError(new Error('请求 AI 服务失败，请检查网络后重试'));
    return;
  }

  if (!resp.ok) {
    callbacks.onError(await readError(resp));
    return;
  }

  const reader = resp.body?.getReader();
  if (!reader) {
    callbacks.onError(new Error('无法读取 AI 返回内容，请重试'));
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'data: [DONE]') continue;
        if (!trimmed.startsWith('data: ')) continue;

        try {
          const json = JSON.parse(trimmed.slice(6));
          const text = json.choices?.[0]?.delta?.content;
          if (text) callbacks.onChunk(text);
        } catch {
          // 忽略无法解析的片段
        }
      }
    }
    callbacks.onDone();
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return;
    callbacks.onError(new Error('AI 输出中断，请重试'));
  }
}

/** 非流式取完整书籍信息（备用） */
export async function fetchBookInfo(
  title: string,
  author: string,
  signal?: AbortSignal
): Promise<string> {
  const resp = await fetch('/api/ai', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ task: 'book-info', payload: { title, author } }),
    signal,
  });
  if (!resp.ok) throw await readError(resp);

  const reader = resp.body?.getReader();
  if (!reader) throw new Error('无法读取 AI 返回内容');
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      if (trimmed === 'data: [DONE]') continue;
      try {
        const json = JSON.parse(trimmed.slice(6));
        const text = json.choices?.[0]?.delta?.content;
        if (text) full += text;
      } catch {
        /* ignore */
      }
    }
  }
  return full;
}
