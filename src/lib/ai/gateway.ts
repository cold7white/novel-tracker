// 校内网关「浏览器直连」兜底。
//
// 背景：学校网关只放行中国大陆 IP，Vercel 的服务器在境外，调不通。
// 但你的浏览器在校园网 / 校园 VPN 下是通的，且网关放开了 CORS（Allow-Origin: *），
// 所以服务器不可用时，可以由浏览器直接调网关。
//
// 代价：key 会存在浏览器 localStorage 里（只在本机、只给自己用）。
// 安全提醒：不要在公共电脑上保存。

export const GATEWAY_BASE = 'https://newapi.sufe.edu.cn/v1';
export const GATEWAY_MODEL = 'deepseek-v4.1-flash';

const KEY_STORAGE = 'novel-tracker-gateway-key';

export function getGatewayKey(): string {
  try {
    return (localStorage.getItem(KEY_STORAGE) || '').trim();
  } catch {
    return '';
  }
}

export function hasGatewayKey(): boolean {
  return Boolean(getGatewayKey());
}

export function setGatewayKey(key: string): void {
  try {
    const v = key.trim();
    if (v) localStorage.setItem(KEY_STORAGE, v);
    else localStorage.removeItem(KEY_STORAGE);
  } catch {
    /* ignore */
  }
}

function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${getGatewayKey()}`,
  };
}

/**
 * 直连网关做一次对话。
 * stream=true 时逐段回调 onChunk，并返回完整文本；stream=false 时返回完整文本。
 */
export async function gatewayChat(options: {
  system: string;
  user: string;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
  signal?: AbortSignal;
  onChunk?: (text: string) => void;
}): Promise<string> {
  const { system, user, temperature = 0.7, maxTokens = 4096, stream = false, signal, onChunk } = options;
  const key = getGatewayKey();
  if (!key) throw Object.assign(new Error('还没有填写直连用的 key'), { code: 'NO_KEY' });

  const resp = await fetch(`${GATEWAY_BASE}/chat/completions`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      model: GATEWAY_MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      temperature,
      max_tokens: maxTokens,
      stream,
    }),
    signal,
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    const code = resp.status === 401 || resp.status === 403
      ? 'AUTH'
      : resp.status === 429
        ? 'QUOTA'
        : 'UPSTREAM';
    const err = new Error(
      code === 'AUTH'
        ? '直连网关鉴权失败，请检查保存的 key'
        : code === 'QUOTA'
          ? '直连网关请求过于频繁或额度用完，稍后再试'
          : `直连网关返回错误（${resp.status}）：${text.slice(0, 120) || '无详细信息'}`
    );
    (err as any).code = code;
    throw err;
  }

  if (!stream) {
    const data = await resp.json();
    return String(data?.choices?.[0]?.message?.content || '');
  }

  const reader = resp.body?.getReader();
  if (!reader) throw new Error('无法读取网关返回内容');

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
      if (!trimmed || trimmed === 'data: [DONE]' || !trimmed.startsWith('data: ')) continue;
      try {
        const json = JSON.parse(trimmed.slice(6));
        const text = json?.choices?.[0]?.delta?.content;
        if (text) {
          full += text;
          onChunk?.(text);
        }
      } catch {
        /* 忽略无法解析的片段 */
      }
    }
  }
  return full;
}