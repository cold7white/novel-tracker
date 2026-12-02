import React from 'react';
import type { Excerpt } from '../types/excerpt';
import './ExcerptCard.css';

interface ExcerptCardProps {
  excerpt: Excerpt;
  onClick: (excerpt: Excerpt) => void;
  onDelete: (id: string) => void;
}

const MAX_KEYWORDS = 5;

const ExcerptCard: React.FC<ExcerptCardProps> = ({ excerpt, onClick, onDelete }) => {
  const handleDelete = (e: React.MouseEvent) => {
    e.stopPropagation();
    onDelete(excerpt.id);
  };

  const handleClick = () => {
    onClick(excerpt);
  };

  const ai = excerpt.aiAnalysis;
  const keywords = ai?.keywords || [];
  const visibleKeywords = keywords.slice(0, MAX_KEYWORDS);
  const extraKeywords = keywords.length - visibleKeywords.length;

  return (
    <div className="excerpt-card" onClick={handleClick}>
      <button className="excerpt-delete-btn" onClick={handleDelete}>
        ×
      </button>

      <div className="excerpt-top">
        {(excerpt.chapter || excerpt.pageNumber || excerpt.excerptDate) ? (
          <div className="excerpt-meta">
            {excerpt.chapter && <span className="excerpt-chapter">{excerpt.chapter}</span>}
            {excerpt.pageNumber && <span className="excerpt-page">第 {excerpt.pageNumber} 页</span>}
            {excerpt.excerptDate && <span className="excerpt-date">{excerpt.excerptDate}</span>}
          </div>
        ) : <div className="excerpt-meta" />}

        {ai && (
          <span className="excerpt-ai-badge" title="已由 AI 解读">
            <span className="excerpt-ai-badge-icon">✦</span>AI
          </span>
        )}
      </div>

      <div className="excerpt-content">{excerpt.content}</div>

      {excerpt.note && (
        <div className="excerpt-note">
          {excerpt.note}
        </div>
      )}

      {ai?.summary && (
        <div className="excerpt-ai-summary">
          <span className="excerpt-ai-label">摘要</span>
          {ai.summary}
        </div>
      )}

      {visibleKeywords.length > 0 && (
        <div className="excerpt-ai-keywords">
          {visibleKeywords.map((kw, i) => (
            <span className="excerpt-ai-chip" key={`${kw}-${i}`}>{kw}</span>
          ))}
          {extraKeywords > 0 && (
            <span className="excerpt-ai-chip excerpt-ai-chip-more">+{extraKeywords}</span>
          )}
        </div>
      )}
    </div>
  );
};

export default ExcerptCard;
