import React from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import rehypeHighlight from 'rehype-highlight'
import 'highlight.js/styles/atom-one-dark.css'
import 'katex/dist/katex.min.css'

export default function MarkdownContent({ content }: { content: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkMath]}
      rehypePlugins={[rehypeKatex, [rehypeHighlight, { detect: true }]]}
      components={{
        code({ inline, children }) {
          return inline ? (
            <code className="bg-muted px-1.5 py-0.5 rounded font-mono text-sm">{children}</code>
          ) : (
            <pre className="bg-black rounded-lg p-4 overflow-x-auto my-2"><code>{children}</code></pre>
          )
        },
      }}
    >
      {content}
    </ReactMarkdown>
  )
}
