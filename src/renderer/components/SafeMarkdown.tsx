import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const plugins = [remarkGfm]

/** The words of an author: no HTML, links or pictures of theirs. */
export function SafeMarkdown({ children }: { children: string }) {
  return <Markdown skipHtml remarkPlugins={plugins} components={{ a: ({ children }) => children, img: ({ alt }) => alt || null }}>{children}</Markdown>
}
