import { Fragment } from 'react';
import { parseInlineMarkdown, parseMarkdownBlocks, type MarkdownBlock } from '../lib/markdown';

export interface MarkdownProps {
  source: string;
  className?: string;
}

function Inline({ text }: { text: string }) {
  const tokens = parseInlineMarkdown(text);
  return (
    <>
      {tokens.map((tok, idx) => {
        if (tok.type === 'code') {
          return (
            <code
              key={idx}
              className="rounded bg-slate-100 dark:bg-slate-800 px-1 py-0.5 font-mono text-[0.92em] text-slate-800 dark:text-slate-200 break-all [overflow-wrap:anywhere]"
            >
              {tok.text}
            </code>
          );
        }
        if (tok.type === 'bold') {
          return (
            <strong key={idx} className="font-semibold text-slate-900 dark:text-slate-100">
              {tok.text}
            </strong>
          );
        }
        return <Fragment key={idx}>{tok.text}</Fragment>;
      })}
    </>
  );
}

function Block({ block }: { block: MarkdownBlock }) {
  switch (block.type) {
    case 'heading': {
      const cls =
        block.level === 1
          ? 'text-lg font-semibold'
          : block.level === 2
            ? 'text-base font-semibold'
            : block.level === 3
              ? 'text-sm font-semibold'
              : 'text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400';
      return (
        <p className={`${cls} text-slate-900 dark:text-slate-100 break-words [overflow-wrap:anywhere] min-w-0`}>
          <Inline text={block.text} />
        </p>
      );
    }
    case 'list':
      return block.ordered ? (
        <ol className="list-decimal pl-5 space-y-1 text-sm leading-relaxed text-slate-700 dark:text-slate-300 min-w-0">
          {block.items.map((item, idx) => (
            <li key={idx} className="break-words [overflow-wrap:anywhere] min-w-0">
              <Inline text={item} />
            </li>
          ))}
        </ol>
      ) : (
        <ul className="list-disc pl-5 space-y-1 text-sm leading-relaxed text-slate-700 dark:text-slate-300 min-w-0">
          {block.items.map((item, idx) => (
            <li key={idx} className="break-words [overflow-wrap:anywhere] min-w-0">
              <Inline text={item} />
            </li>
          ))}
        </ul>
      );
    case 'code':
      return (
        <pre className="rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-3 text-xs font-mono text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words [overflow-wrap:anywhere] overflow-x-auto max-w-full min-w-0">
          <code className="font-mono whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{block.code}</code>
        </pre>
      );
    case 'quote':
      return (
        <blockquote className="border-l-2 border-slate-300 dark:border-slate-700 pl-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400 break-words [overflow-wrap:anywhere] min-w-0">
          {block.text.split('\n').map((line, idx) => (
            <p key={idx} className="break-words [overflow-wrap:anywhere]">
              <Inline text={line} />
            </p>
          ))}
        </blockquote>
      );
    default:
      return (
        <p className="text-sm leading-relaxed text-slate-700 dark:text-slate-300 whitespace-pre-wrap break-words [overflow-wrap:anywhere] min-w-0">
          <Inline text={block.text} />
        </p>
      );
  }
}

/** Read-only simple Markdown renderer for guide bodies (#6). */
export function Markdown({ source, className = '' }: MarkdownProps) {
  const blocks = parseMarkdownBlocks(source);
  if (blocks.length === 0) {
    return <p className="text-xs text-slate-500 dark:text-slate-400">（本文なし）</p>;
  }
  return (
    <div className={`space-y-3 min-w-0 max-w-full ${className}`}>
      {blocks.map((block, idx) => (
        <Block key={idx} block={block} />
      ))}
    </div>
  );
}
