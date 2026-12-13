import { createContext, isValidElement, memo, use, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Check, Copy } from 'lucide-react'
import { openFromTerminal } from '@/lib/open'
import { openLink } from '@/lib/browser'
import { toast } from '@/lib/store'

const Line = createContext('')

/** `src/a.ts`, `./b.png`, `C:\x\y.md:12`: something to open rather than read. */
const PATH = /^(?:~|\.{1,2}|[A-Za-z]:)?[\\/]?(?:[\w.@()+-]+[\\/])*[\w.@()+-]+\.[A-Za-z]\w{0,7}(?::\d+(?:[:-]\d+)?)?$/
const isPath = (t: string): boolean => PATH.test(t) && (/[\\/]/.test(t) || /\.(?:tsx?|jsx?|mjs|json|md|css|html?|py|rs|go|java|cs|rb|php|sql|ya?ml|toml|sh|ps1|txt|png|jpe?g|svg|pdf|csv)(?::|$)/i.test(t))

const textOf = (n: ReactNode): string => (typeof n === 'string' || typeof n === 'number' ? String(n) : Array.isArray(n) ? n.map(textOf).join('') : isValidElement<{ children?: ReactNode }>(n) ? textOf(n.props.children) : '')

function Path({ children, to }: { children: ReactNode; to: string }) {
  const id = use(Line)
  return (
    <button className="path inline text-left" onClick={() => void openFromTerminal(id, to)}>
      {children}
    </button>
  )
}

function Block({ children }: { children?: ReactNode }) {
  const [done, setDone] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const copy = (): void => {
    void navigator.clipboard.writeText(textOf(children).replace(/\n$/, '')).then(
      () => {
        setDone(true)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setDone(false), 1600)
      },
      () => toast('Couldn’t copy the code.', 'error')
    )
  }
  return (
    <div className="code-block">
      <pre tabIndex={0} aria-label="Code">
        {children}
      </pre>
      <button className="tap absolute top-0 right-0 !bg-raise" aria-label={done ? 'Copied' : 'Copy code'} onClick={copy}>
        {done ? <Check size={17} /> : <Copy size={17} />}
      </button>
    </div>
  )
}

const parts: Components = {
  pre: ({ children }) => <Block>{children}</Block>,
  code: ({ children, className }) => {
    const t = textOf(children)
    const code = <code className={className}>{children}</code>
    return !className && isPath(t) ? <Path to={t}>{code}</Path> : code
  },
  a: ({ href, children }) =>
    href && /^https?:/i.test(href) ? (
      <a
        href={href}
        rel="noreferrer"
        onClick={(e) => {
          e.preventDefault()
          openLink(href)
        }}
      >
        {children}
      </a>
    ) : href && !/^(?:#|[a-z][\w+.-]+:)/i.test(href) ? (
      <Path to={decodeURIComponent(href.replace(/%(?![\da-f]{2})/gi, '%25')).replace(/#L(\d+).*$/, ':$1')}>{children}</Path>
    ) : (
      <>{children}</>
    ),
  // Never fetched: a picture's address can carry text out of the conversation.
  img: ({ alt, src }) => (typeof src === 'string' && /^https?:/i.test(src) ? <button className="path" onClick={() => openLink(src)}>{alt || 'Image'}</button> : <Path to={String(src ?? '')}>{alt || 'Image'}</Path>),
  table: ({ children }) => (
    <div className="table-wrap" tabIndex={0} role="region" aria-label="Table">
      <table>{children}</table>
    </div>
  ),
  // The page has its own headings: these start below them.
  h1: ({ children }) => <h3 data-h="1">{children}</h3>,
  h2: ({ children }) => <h3 data-h="2">{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
  h4: ({ children }) => <h5>{children}</h5>,
  h5: ({ children }) => <h6>{children}</h6>,
  h6: ({ children }) => <h6>{children}</h6>
}
const plugins = [remarkGfm]

/** A reply, formatted. HTML in it stays text. */
export default memo(function Markdown({ text, id }: { text: string; id: string }) {
  return (
    <Line value={id}>
      <div className="prose">
        <ReactMarkdown remarkPlugins={plugins} components={parts}>
          {text}
        </ReactMarkdown>
      </div>
    </Line>
  )
})
