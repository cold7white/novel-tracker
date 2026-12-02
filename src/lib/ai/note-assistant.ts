// 书摘智能解读：让 AI 对「书摘 + 笔记」提炼摘要 / 关键词 / 主题分类 / 核心观点。
// 走服务端 /api/ai，浏览器不持有任何模型 key。

import type { ExcerptAIAnalysis } from '../../types/excerpt';

export class AIAssistError extends Error {
  code: 'EMPTY_INPUT' | 'AUTH' | 'QUOTA' | 'NETWORK' | 'BAD_RESPONSE' | 'NOT_CONFIGURED' | 'UNKNOWN';
  constructor(code: AIAssistError['code'], message: string) {
    super(message);
    this.code = code;
    this.name = 'AIAssistError';
  }
}

export interface ExcerptAnalysisInput {
  title?: string;
  author?: string;
  content: string;
  note?: string;
}

export async function analyzeExcerpt(
  input: ExcerptAnalysisInput,
  externalSignal?: AbortSignal
): Promise<ExcerptAIAnalysis> {
  if (!input.content || !input.content.trim()) {
    throw new AIAssistError('EMPTY_INPUT', '这段书摘还没有内容');
  }

  let resp: Response;
  try {
    resp = await fetch('/api/ai', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ task: 'excerpt-analysis', payload: input }),
      signal: externalSignal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    throw new AIAssistError('NETWORK', '连不上 AI 服务，请检查网络后重试');
  }

  if (!resp.ok) {
    let message = '';
    let code: AIAssistError['code'] = 'UNKNOWN';
    try {
      const body = await resp.json();
      message = body?.message || '';
      if (body?.code === 'RATE_LIMIT' || body?.code === 'QUOTA') code = 'QUOTA';
      else if (body?.code === 'AUTH') code = 'AUTH';
      else if (body?.code === 'NOT_CONFIGURED') code = 'NOT_CONFIGURED';
    } catch {
      /* ignore */
    }
    if (!message) {
      message = resp.status >= 500
        ? 'AI 服务连不上：本地开发请先启动 node dev-api.mjs，线上请确认已配置 AI_API_KEY'
        : `AI 服务返回错误（${resp.status}）`;
    }
    throw new AIAssistError(code, message);
  }

  let data: any;
  try {
    data = await resp.json();
  } catch {
    throw new AIAssistError('BAD_RESPONSE', 'AI 返回内容无法解析，请重试');
  }

  const summary = String(data?.summary || '').trim();
  const keywords: string[] = Array.isArray(data?.keywords) ? data.keywords : [];
  const themes: string[] = Array.isArray(data?.themes) ? data.themes : [];
  const keyPoints: string[] = Array.isArray(data?.keyPoints) ? data.keyPoints : [];

  if (!summary && !keywords.length && !keyPoints.length) {
    throw new AIAssistError('BAD_RESPONSE', 'AI 没有给出结果，请重试');
  }

  return { summary, keywords, themes, keyPoints };
}
