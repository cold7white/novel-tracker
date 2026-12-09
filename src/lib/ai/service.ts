// AI 服务层。
//
// 默认走服务端代理 /api/ai（key 只存在 Vercel 环境变量里）。
// 若服务端不可用（境外服务器访问不到校内网关），且浏览器里保存了直连 key，
// 则自动改为「浏览器直连校内网关」兜底 —— 只在校园网 / 校园 VPN 下才会成功。

import { SYSTEM_BOOK_INFO } from './prompts';
import { gatewayChat, hasGatewayKey } from './gateway';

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

/** 哪些错误值得切到「浏览器直连」：服务端没配 key、或网络层到不了上游 */
function shouldFallback(err: any): boolean {
  const code = err?.code;
  return code === 'NETWORK' || code === 'NOT_CONFIGURED' || code === 'UNKNOWN';
}

function directBookInfoPrompt(title: string, author: string): string {
  return `请为《${title}》（作者：${author || '未知'}）生成书籍信息`;
}

/** 直连网关生成书籍信息（流式） */
async function streamBookInfoDirect(
  title: string,
  author: string,
  callbacks: AIStreamCallbacks,
  signal?: AbortSignal
): Promise<void> {
  try {
    await gatewayChat({
      system: SYSTEM_BOOK_INFO,
      user: directBookInfoPrompt(title, author),
      temperature: 0.7,
      maxTokens: 4096,
      stream: true,
      signal,
      onChunk: callbacks.onChunk,
    });
    callbacks.onDone();
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') return;
    callbacks.onError(err as Error);
  }
}

/** 把服务端透传的 SSE 解析成文本增量 */
async function pumpSSE(resp: Response, callbacks: AIStreamCallbacks): Promise<void> {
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

/**
 * 生成书籍信息（流式）。
 * 优先服务端，失败时若本机存了 key 就走浏览器直连。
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
    if (hasGatewayKey()) {
      await streamBookInfoDirect(title, author, callbacks, signal);
      return;
    }
    callbacks.onError(new Error('请求 AI 服务失败，请检查网络后重试'));
    return;
  }

  if (!resp.ok) {
    const err: any = await readError(resp);
    if (shouldFallback(err) && hasGatewayKey()) {
      await streamBookInfoDirect(title, author, callbacks, signal);
      return;
    }
    callbacks.onError(err);
    return;
  }

  await pumpSSE(resp, callbacks);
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

  if (!resp.ok) {
    const err: any = await readError(resp);
    if (shouldFallback(err) && hasGatewayKey()) {
      return gatewayChat({
        system: SYSTEM_BOOK_INFO,
        user: directBookInfoPrompt(title, author),
        temperature: 0.7,
        maxTokens: 4096,
        stream: false,
        signal,
      });
    }
    throw err;
  }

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