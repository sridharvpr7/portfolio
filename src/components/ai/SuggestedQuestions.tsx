import React, { useState } from 'react';
import { ChevronDown, ChevronUp, Shuffle, Sparkles } from 'lucide-react';
import {
  POPULAR_QUESTIONS,
  SUGGESTED_QUESTION_CATEGORIES,
} from './aiKnowledge';

interface SuggestedQuestionsProps {
  onSelectQuestion: (question: string) => void;
  disabled: boolean;
  defaultExpanded?: boolean;
}

export const SuggestedQuestions: React.FC<SuggestedQuestionsProps> = ({
  onSelectQuestion,
  disabled,
  defaultExpanded = true,
}) => {
  const [activeTab, setActiveTab] = useState<string>('popular');
  const [isExpanded, setIsExpanded] = useState<boolean>(defaultExpanded);

  const activeQuestions =
    activeTab === 'popular'
      ? POPULAR_QUESTIONS
      : SUGGESTED_QUESTION_CATEGORIES.find(c => c.id === activeTab)?.questions ?? POPULAR_QUESTIONS;

  const handleSurprise = () => {
    if (disabled) return;
    const allQuestions = SUGGESTED_QUESTION_CATEGORIES.flatMap(c => c.questions);
    const randomQ = allQuestions[Math.floor(Math.random() * allQuestions.length)];
    if (randomQ) {
      onSelectQuestion(randomQ);
    }
  };

  return (
    <div className="ai-suggestions-bar" aria-label="Suggested questions">
      <div className="ai-suggestions-header">
        <button
          type="button"
          className="ai-suggestions-toggle"
          onClick={() => setIsExpanded(prev => !prev)}
          aria-expanded={isExpanded}
        >
          <Sparkles size={12} className="ai-suggestions-icon" aria-hidden="true" />
          <span>Suggested Questions</span>
          {isExpanded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
        </button>

        <button
          type="button"
          className="ai-surprise-btn"
          onClick={handleSurprise}
          disabled={disabled}
          title="Ask a random question"
          aria-label="Surprise me with a random question"
        >
          <Shuffle size={11} aria-hidden="true" />
          <span>Surprise me</span>
        </button>
      </div>

      {isExpanded && (
        <>
          <div className="ai-category-tabs" role="tablist" aria-label="Question categories">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'popular'}
              className={`ai-category-tab ${activeTab === 'popular' ? 'active' : ''}`}
              onClick={() => setActiveTab('popular')}
            >
              Popular
            </button>
            {SUGGESTED_QUESTION_CATEGORIES.map(cat => (
              <button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={activeTab === cat.id}
                className={`ai-category-tab ${activeTab === cat.id ? 'active' : ''}`}
                onClick={() => setActiveTab(cat.id)}
              >
                {cat.label}
              </button>
            ))}
          </div>

          <div className="ai-chips-grid" role="tabpanel">
            {activeQuestions.map((q) => (
              <button
                key={q}
                type="button"
                className="ai-chip"
                onClick={() => onSelectQuestion(q)}
                disabled={disabled}
              >
                {q}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
};
