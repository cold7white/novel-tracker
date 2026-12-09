import React, { useState, useCallback, useRef, useEffect } from 'react';
import { streamBookInfo } from '../lib/ai/service';
import { analyzeExcerpt } from '../lib/ai/note-assistant';
import { getGatewayKey, setGatewayKey } from '../lib/ai/gateway';
import type { Excerpt, ExcerptAIAnalysis } from '../types/excerpt';
import './AIBookTab.css';

interface AIBookTabProps {
  title: string;
  author: string;
  aiContent?: string;
  onSaveContent: (content: string) => void;
  excerpts?: Excerpt[];
  onSaveExcerptAnalysis?: (excerptId: string, analysis: ExcerptAIAnalysis) => void;
}

/** 把书摘压成一行预览，用于下拉选择 */
function previewOf(excerpt: Excerpt): string {
  const raw = (excerpt.content || '').replace(/\s+/g, ' ').trim();
  const head = raw.slice(0, 18);
  return raw.length > 18 ? `${head}…` : head || '（空书摘）';
}

const AIBookTab: React.FC<AIBookTabProps> = ({
  title,
  author,
  aiContent,
  onSaveContent,
  excerpts = [],
  onSaveExcerptAnalysis,
}) => {
  // ── 书籍信息 ───────────────────────────────────────────────────────────────
  const [content, setContent] = useState(() => aiContent || '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // ── 书摘解读 ───────────────────────────────────────────────────────────────
  const [panelOpen, setPanelOpen] = useState(false);
  const [selectedId, setSelectedId] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<ExcerptAIAnalysis | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [savedHint, setSavedHint] = useState(false);

  // ── 连接设置（服务器连不上时，用浏览器直连校内网关）────────────────────────
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyValue, setKeyValue] = useState(() => getGatewayKey());
  const [keySaved, setKeySaved] = useState(false);

  useEffect(() => {
    if (aiContent) setContent(aiContent);
  }, [aiContent]);

  useEffect(() => () => { abortRef.current?.abort(); }, []);

  const handleGenerate = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setContent('');
    setError(null);
    setLoading(true);

    let full = '';
    streamBookInfo(
      title,
      author,
      {
        onChunk: (text) => {
          full += text;
          setContent(full);
        },
        onDone: () => {
          setLoading(false);
          onSaveContent(full);
        },
        onError: (err) => {
          setError(err.message);
          setLoading(false);
        },
      },
      controller.signal
    );
  }, [title, author, onSaveContent]);

  const selected = excerpts.find(e => e.id === selectedId) || null;

  const handleAnalyze = async () => {
    if (!selected || analyzing) return;
    setAnalyzing(true);
    setAnalysisError(null);
    setSavedHint(false);
    setAnalysis(null);

    try {
      const result = await analyzeExcerpt({
        title,
        author,
        content: selected.content,
        note: selected.note,
      });
      setAnalysis(result);
      if (onSaveExcerptAnalysis) {
        onSaveExcerptAnalysis(selected.id, result);
        setSavedHint(true);
      }
    } catch (err) {
      setAnalysisError((err as Error)?.message || '解读失败，请重试');
    } finally {
      setAnalyzing(false);
    }
  };

  // ── Markdown 轻量渲染 ─────────────────────────────────────────────────────
  const renderMarkdown = (text: string) => {
    let html = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    html = html.replace(/&gt;/g, '>');

    const lines = html.split('\n');
    const result: string[] = [];
    let inBlockquote = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];

      if (line.startsWith('> ') || line === '>') {
        if (!inBlockquote) {
          result.push('<blockquote class="ai-blockquote">');
          inBlockquote = true;
        }
        let quoteLine = line.replace(/^>\s?/, '').replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        if (quoteLine.startsWith('- ')) quoteLine = `<li>${quoteLine.slice(2)}</li>`;
        result.push(`<p>${quoteLine}</p>`);
      } else {
        if (inBlockquote) {
          result.push('</blockquote>');
          inBlockquote = false;
        }
        if (line.trim() === '') {
          result.push('<br/>');
        } else {
          let processedLine = line.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
          if (processedLine.startsWith('- ')) processedLine = `<li>${processedLine.slice(2)}</li>`;
          else processedLine = `<span>${processedLine}</span>`;
          result.push(processedLine);
        }
      }
    }

    if (inBlockquote) result.push('</blockquote>');
    return result.join('\n');
  };

  const hasContent = content.trim().length > 0;

  return (
    <div className={`ai-book-tab${panelOpen ? ' ai-book-tab--panel' : ''}`}>
      {/* 工具栏 */}
      <div className="ai-book-toolbar">
        <button className="btn btn-secondary ai-book-action" onClick={handleGenerate} disabled={loading}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
            <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/>
          </svg>
          {loading ? '生成中…' : hasContent ? '重新生成书籍信息' : '生成书籍信息'}
        </button>

        <button
          className={`btn btn-secondary ai-book-action${panelOpen ? ' ai-book-action--on' : ''}`}
          onClick={() => setPanelOpen(v => !v)}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
            <path d="M3 5h18v2H3zm0 6h18v2H3zm0 6h12v2H3z"/>
          </svg>
          书摘解读
          {excerpts.length > 0 && <span className="ai-book-count">{excerpts.length}</span>}
        </button>

        <button
          className={`ai-book-conn${keyValue.trim() ? ' ai-book-conn--on' : ''}`}
          onClick={() => { setKeyOpen(v => !v); setKeySaved(false); }}
          title={keyValue.trim() ? '已启用浏览器直连' : 'AI 连不上？点这里设置浏览器直连'}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
            <path d="M9 2h2v5H9zm4 0h2v5h-2zM7 8h10v3a5 5 0 01-5 5 5 5 0 01-5-5zm4 8h2v6h-2z"/>
          </svg>
        </button>
      </div>

      {/* 直连设置 */}
      {keyOpen && (
        <div className="ai-book-key">
          <input
            type="password"
            className="ai-book-key-input"
            placeholder="粘贴校内网关 key，仅保存在本机浏览器"
            value={keyValue}
            onChange={(e) => { setKeyValue(e.target.value); setKeySaved(false); }}
          />
          <button
            className="btn btn-secondary ai-book-key-btn"
            onClick={() => { setGatewayKey(keyValue); setKeyValue(getGatewayKey()); setKeySaved(true); }}
          >
            保存
          </button>
          {keySaved && <span className="ai-book-key-hint">已保存，服务器连不上时会自动改用直连</span>}
        </div>
      )}

      {/* 错误 */}
      {error && (
        <div className="ai-book-error">
          <span>{error}</span>
          <button className="btn btn-primary ai-book-retry-btn" onClick={handleGenerate}>重试</button>
        </div>
      )}

      {/* 加载中（还没有内容时） */}
      {loading && !hasContent && (
        <div className="ai-book-loading">
          <div className="ai-book-loading-dots">
            <span></span><span></span><span></span>
          </div>
          <p>AI 正在分析《{title}》...</p>
        </div>
      )}

      {/* 书籍信息内容 */}
      {hasContent && (
        <div
          className={`ai-book-content${loading ? ' ai-book-content--streaming' : ''}`}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(content) }}
        />
      )}

      {/* 空状态 */}
      {!hasContent && !loading && !error && (
        <div className="ai-book-empty">
          <svg width="44" height="44" viewBox="0 0 1024 1024" fill="currentColor" opacity="0.2">
            <path d="M874.2 137.8H149.8c-39.3 0-71.2 31.9-71.2 71.2v427.2c0 39.3 31.9 71.2 71.2 71.2h213.6l85.4 85.4c5.6 5.6 13 8.5 20.2 8.5s14.6-2.8 20.2-8.5l85.4-85.4h299.6c39.3 0 71.2-31.9 71.2-71.2V209c0-39.3-31.9-71.2-71.2-71.2z"/>
          </svg>
          <p className="ai-book-empty-title">点上方「生成书籍信息」，让 AI 整理这本书的平台、标签、简介和相似作品</p>
          {excerpts.length > 0 && (
            <p className="ai-book-empty-sub">或者打开「书摘解读」，把已有书摘提炼成笔记</p>
          )}
        </div>
      )}

      {/* 书摘解读面板 */}
      {panelOpen && (
        <div className="ai-excerpt-panel">
          <div className="ai-excerpt-panel-head">
            <span className="ai-excerpt-panel-title">书摘解读</span>
            {excerpts.length > 0 && (
              <select
                className="ai-excerpt-select"
                value={selectedId}
                onChange={(e) => {
                  setSelectedId(e.target.value);
                  setAnalysis(null);
                  setAnalysisError(null);
                  setSavedHint(false);
                }}
              >
                <option value="">选择一条书摘…</option>
                {excerpts.map((e, i) => (
                  <option key={e.id} value={e.id}>
                    {i + 1}. {previewOf(e)}
                    {e.aiAnalysis ? '（已解读）' : ''}
                  </option>
                ))}
              </select>
            )}
          </div>

          {excerpts.length === 0 && (
            <p className="ai-excerpt-hint">这本书还没有书摘。先去「书摘」页记录几段，再回来让 AI 提炼。</p>
          )}

          {excerpts.length > 0 && (
            <div className="ai-excerpt-body">
              {selected && <div className="ai-excerpt-source">{selected.content}</div>}

              <button
                className="ai-excerpt-run"
                onClick={handleAnalyze}
                disabled={!selected || analyzing}
              >
                {analyzing ? '解读中…' : selected?.aiAnalysis ? '重新解读' : '生成解读'}
              </button>

              {analysisError && <div className="ai-excerpt-err">{analysisError}</div>}

              {analysis && (
                <div className="ai-excerpt-result">
                  {analysis.summary && (
                    <div className="ai-excerpt-block">
                      <h4 className="ai-excerpt-label">摘要</h4>
                      <p className="ai-excerpt-summary">{analysis.summary}</p>
                    </div>
                  )}
                  {analysis.keywords.length > 0 && (
                    <div className="ai-excerpt-block">
                      <h4 className="ai-excerpt-label">关键词</h4>
                      <div className="ai-excerpt-chips">
                        {analysis.keywords.map((k, i) => <span key={`${k}-${i}`}>{k}</span>)}
                      </div>
                    </div>
                  )}
                  {analysis.themes.length > 0 && (
                    <div className="ai-excerpt-block">
                      <h4 className="ai-excerpt-label">主题分类</h4>
                      <div className="ai-excerpt-chips ai-excerpt-chips--theme">
                        {analysis.themes.map((t, i) => <span key={`${t}-${i}`}>{t}</span>)}
                      </div>
                    </div>
                  )}
                  {analysis.keyPoints.length > 0 && (
                    <div className="ai-excerpt-block">
                      <h4 className="ai-excerpt-label">核心观点</h4>
                      <ul className="ai-excerpt-points">
                        {analysis.keyPoints.map((p, i) => <li key={i}>{p}</li>)}
                      </ul>
                    </div>
                  )}
                  {savedHint && <p className="ai-excerpt-saved">已保存到这条书摘</p>}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default AIBookTab;
