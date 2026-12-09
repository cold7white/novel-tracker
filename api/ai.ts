// Vercel Serverless Function：/api/ai
// 所有模型调用都在这里发生，API Key 只存在于服务端环境变量，绝不下发到浏览器。
//
// 需要的环境变量（Vercel → Settings → Environment Variables）：
//   AI_API_KEY   必填，DeepSeek 的 key（https://platform.deepseek.com 申请）
//   AI_BASE_URL  选填，默认 https://api.deepseek.com
//   AI_MODEL     选填，默认 deepseek-flash

type Req = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: any;
};
type Res = {
  statusCode: number;
  setHeader: (k: string, v: string) => void;
  end: (body?: any) => void;
  write: (chunk: any) => void;
  status: (code: number) => Res;
  json: (body: any) => void;
};

const BASE_URL = (process.env.AI_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/, '');
const API_KEY = process.env.AI_API_KEY || '';
const MODEL = process.env.AI_MODEL || 'deepseek-flash';

// ─── 简易限流：同一 IP 每分钟 12 次、每天 200 次 ────────────────────────────────
// serverless 实例级内存，冷启动会重置；够挡住脚本刷额度，不做强一致。
const buckets = new Map<string, { minuteKey: string; minute: number; dayKey: string; day: number }>();

function allow(ip: string): boolean {
  const now = Date.now();
  const minuteKey = String(Math.floor(now / 60000));
  const dayKey = new Date(now + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const b = buckets.get(ip) || { minuteKey, minute: 0, dayKey, day: 0 };
  if (b.minuteKey !== minuteKey) {
    b.minuteKey = minuteKey;
    b.minute = 0;
  }
  if (b.dayKey !== dayKey) {
    b.dayKey = dayKey;
    b.day = 0;
  }
  if (b.minute >= 12 || b.day >= 200) {
    buckets.set(ip, b);
    return false;
  }
  b.minute += 1;
  b.day += 1;
  buckets.set(ip, b);
  return true;
}

// ─── Prompt ──────────────────────────────────────────────────────────────────

const SYSTEM_BOOK_INFO = `你是一位书籍信息整理与推荐助手，负责从书籍本身及全网公开的社交/平台数据中提取信息，并根据"书籍客观特征 + 社交热度信号"推荐相似作品。不引入主观评价（如"必读""经典"）。

请为指定书籍生成以下内容，采用简洁美观的排版。

## 排版要求
- 使用纯文本 + 少量 Markdown（仅限 **粗体**、- 列表、> 引用块）。
- 各板块之间用一个空行分隔。
- 基本信息每项一行，用 **字段**：值 格式。
- 类似小说推荐用 > 引用块，每个推荐之间空一行。

## 输出格式

**书名**：《书名》
**作者**：作者名（笔名 · 首发平台）

**发布平台**：xxx
**时间**：xxx
**连载状态**：已完结 / 连载中
**字数**：xxx 万字
**标签**：#标签1 #标签2 #标签3
**主角**：主角名（身份/特点）

内容简介：
（自由撰写，允许完整剧透，可分段，不设字数上限）

类似小说推荐：
> **《推荐1》** · 作者：XXX
> 推荐依据：
> - 客观特征：与本书共享【标签A】【标签B】，主角类型相似，背景均为【XX】。
> - 热度信号：在【起点月票榜/小红书/知乎】上被高频提及 / 高赞书评关联 / 同类读者共同收藏。

> **《推荐2》** · 作者：XXX
> 推荐依据：……

（若无合适推荐，写"无公开匹配信息"）

# 数据来源说明（内部使用，不输出）
可参考以下外部信号（需真实可查，禁止编造）：
- 小说平台：起点月票榜/推荐榜、书友"喜欢这本书的人也喜欢"列表
- 社交平台：小红书笔记中与本书同屏出现的高频书籍、知乎"本书类似作品推荐"的高赞回答
- 书评聚合：豆瓣"同类书单"标签、读者标记的"喜欢这本书的人也喜欢"

# 约束
- 禁止出现"必读""经典""口碑爆棚"等主观评价词。
- 热度信号必须基于真实可查的平台数据（可概括表述），不得编造具体数字或虚假链接。
- 推荐理由必须同时包含"客观特征相似"和"热度信号"两部分。`;

const SYSTEM_EXCERPT = `你是一位专业的读书笔记整理助手。你的工作是把用户的书摘和自己的笔记，整理成结构化、可复用的阅读笔记。你只基于给定材料工作，不臆造书里没写的内容。`;

function buildExcerptPrompt(input: {
  title?: string;
  author?: string;
  content: string;
  note?: string;
}): string {
  const book = input.title
    ? `书名：《${input.title}》${input.author ? `　作者：${input.author}` : ''}\n`
    : '';
  const notePart = input.note && input.note.trim()
    ? `\n我的个人笔记：\n"""\n${input.note.trim()}\n"""\n`
    : '\n（用户没有写个人笔记，请只基于书摘内容分析。）\n';

  return `${book}书摘原文：
"""
${input.content.trim()}
"""
${notePart}
请完成以下整理：
1. summary：用 60~120 字概括这段内容讲了什么、表达了什么观点或情绪，语言平实，不要用"本书是经典""强烈推荐"这类主观评价。
2. keywords：提取 3~6 个最能代表这段内容的关键词，每个 2~6 字，不要用句子。
3. themes：给出 1~3 个主题分类（是「主题」不是「标签堆砌」），例如：人性、成长、权力、孤独、历史、科幻设定。每个 2~4 字。
4. keyPoints：提炼 2~4 条核心观点，每条一句话（不超过 30 字），必须能对应到原文或笔记中的具体表述。

严格要求：
- 只能输出一个 JSON 对象，不要输出任何解释、前言、Markdown 代码块或多余文字。
- 字段名必须是 summary、keywords、themes、keyPoints。
- keywords / themes / keyPoints 必须是字符串数组。
- 如果材料内容太少、无法提炼，就把对应数组留空或者只给 1 条，但 summary 仍然要给。
- 全部使用简体中文。

输出示例：
{"summary":"...","keywords":["..."],"themes":["..."],"keyPoints":["..."]}`;
}

// ─── 结果解析 ────────────────────────────────────────────────────────────────

function stripFence(text: string): string {
  let t = (text || '').trim();
  t = t.replace(/^```[a-zA-Z]*\s*/m, '').replace(/```\s*$/m, '');
  const start = t.indexOf('{');
  const end = t.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) t = t.slice(start, end + 1);
  return t.trim();
}

function asStringArray(v: unknown, max: number): string[] {
  if (Array.isArray(v)) {
    return v.map(x => (typeof x === 'string' ? x : String(x ?? ''))).map(x => x.trim()).filter(Boolean).slice(0, max);
  }
  if (typeof v === 'string' && v.trim()) {
    return v.split(/[、,，;；]/).map(x => x.trim()).filter(Boolean).slice(0, max);
  }
  return [];
}

// ─── 上游调用 ────────────────────────────────────────────────────────────────

async function callUpstream(body: Record<string, any>, stream: boolean): Promise<Response> {
  return fetch(`${BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`,
      Accept: 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    },
    body: JSON.stringify({ model: MODEL, ...body, stream }),
  });
}

/** 诊断：探测上游网关是否可达，返回真实的网络错误原因 */
async function diagnoseUpstream(): Promise<{ ok: boolean; status?: number; detail: string }> {
  const started = Date.now();
  try {
    const r = await fetch(`${BASE_URL}/models`, {
      headers: { Authorization: `Bearer ${API_KEY}` },
      signal: AbortSignal.timeout(12000),
    });
    return { ok: r.ok, status: r.status, detail: `HTTP ${r.status}，耗时 ${Date.now() - started}ms` };
  } catch (err: any) {
    const cause = err?.cause;
    const code = cause?.code || cause?.name || '';
    const msg = cause?.message || err?.message || '未知错误';
    return { ok: false, detail: `fetch 失败：${code ? code + ' / ' : ''}${msg}` };
  }
}

function friendly(status: number, detail: string): { code: string; message: string } {
  if (status === 401 || status === 403) {
    return { code: 'AUTH', message: 'AI 服务鉴权失败，请检查服务端 AI_API_KEY 环境变量' };
  }
  if (status === 429) {
    return { code: 'QUOTA', message: 'AI 请求太频繁或额度已用完，稍后再试' };
  }
  return { code: 'UPSTREAM', message: `AI 接口返回错误（${status}）：${detail.slice(0, 120) || '无详细信息'}` };
}

// ─── 主入口 ──────────────────────────────────────────────────────────────────

export default async function handler(req: Req, res: Res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(204).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ code: 'METHOD', message: '只支持 POST' });
  }
  if (!API_KEY) {
    return res.status(503).json({
      code: 'NOT_CONFIGURED',
      message: 'AI 服务还没开通：请在 Vercel 项目里配置环境变量 AI_API_KEY 后重新部署',
    });
  }

  const rawIp =
    (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
    (req.headers['x-real-ip'] as string) ||
    'unknown';
  if (!allow(rawIp)) {
    return res.status(429).json({ code: 'RATE_LIMIT', message: '请求太频繁，请稍后再试' });
  }

  let body: any = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  const task = body?.task;
  const payload = body?.payload || {};

  try {
    if (task === 'diagnose') {
      const d = await diagnoseUpstream();
      return res.status(d.ok ? 200 : 502).json({
        code: d.ok ? 'OK' : 'NETWORK',
        message: d.detail,
        baseUrl: BASE_URL,
        model: MODEL,
        hasKey: Boolean(API_KEY),
        region: process.env.VERCEL_REGION || 'unknown',
      });
    }

    if (task === 'book-info') {
      if (!payload.title) return res.status(400).json({ code: 'BAD_REQUEST', message: '缺少书名' });

      const upstream = await callUpstream(
        {
          messages: [
            { role: 'system', content: SYSTEM_BOOK_INFO },
            { role: 'user', content: `请为《${payload.title}》（作者：${payload.author || '未知'}）生成书籍信息` },
          ],
          temperature: 0.7,
          max_tokens: 4096,
        },
        true
      );

      if (!upstream.ok || !upstream.body) {
        const text = await upstream.text().catch(() => '');
        const f = friendly(upstream.status, text);
        return res.status(upstream.status || 502).json(f);
      }

      // 透传 SSE 给浏览器
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      const pump = async (): Promise<void> => {
        const { done, value } = await reader.read();
        if (done) {
          res.end();
          return;
        }
        res.write(decoder.decode(value, { stream: true }));
        return pump();
      };
      await pump();
      return;
    }

    if (task === 'excerpt-analysis') {
      if (!payload.content || !String(payload.content).trim()) {
        return res.status(400).json({ code: 'EMPTY_INPUT', message: '请先填写摘录内容' });
      }

      const upstream = await callUpstream(
        {
          messages: [
            { role: 'system', content: SYSTEM_EXCERPT },
            { role: 'user', content: buildExcerptPrompt(payload) },
          ],
          temperature: 0.3,
          max_tokens: 1024,
        },
        false
      );

      if (!upstream.ok) {
        const text = await upstream.text().catch(() => '');
        const f = friendly(upstream.status, text);
        return res.status(upstream.status || 502).json(f);
      }

      const data = await upstream.json();
      const text = data?.choices?.[0]?.message?.content || '';
      if (!text.trim()) {
        return res.status(502).json({ code: 'BAD_RESPONSE', message: 'AI 返回了空内容，请重试' });
      }

      let parsed: any;
      try {
        parsed = JSON.parse(stripFence(text));
      } catch {
        return res.status(502).json({ code: 'BAD_RESPONSE', message: 'AI 返回的内容无法解析，请重试' });
      }

      const summary = String(parsed?.summary || parsed?.摘要 || '').trim();
      const keywords = asStringArray(parsed?.keywords ?? parsed?.关键词, 6);
      const themes = asStringArray(parsed?.themes ?? parsed?.主题 ?? parsed?.categories, 3);
      const keyPoints = asStringArray(parsed?.keyPoints ?? parsed?.coreOpinions ?? parsed?.核心观点, 4);

      if (!summary && !keywords.length && !keyPoints.length) {
        return res.status(502).json({ code: 'BAD_RESPONSE', message: 'AI 没有返回可用的分析结果，请重试' });
      }

      return res.status(200).json({ summary, keywords, themes, keyPoints });
    }

    return res.status(400).json({ code: 'BAD_REQUEST', message: `未知任务类型：${task}` });
  } catch (err: any) {
    const cause = err?.cause;
    const causeText = cause ? [cause.code, cause.message].filter(Boolean).join(' / ') : '';
    const message = err?.name === 'AbortError'
      ? '请求超时或已取消，请重试'
      : `网络请求失败：${err?.message || '未知错误'}${causeText ? `（${causeText}）` : ''}`;
    return res.status(502).json({ code: 'NETWORK', message });
  }
}
