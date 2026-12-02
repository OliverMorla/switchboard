import type { ResearchKey, ResearchServerInfo } from '../../shared/protocol'
import type { McpServer } from './mcp'

/**
 * MCP servers that give Research lines what the agents' own web tools lack: current library
 * docs, questions over a GitHub repo, semantic search with clean full text, JavaScript pages
 * and PDFs, papers. Checked on 2026-11-30 against each vendor's docs, and the hosted ones
 * called live without a key. Free tiers have caps the vendors don't publish.
 */
interface Entry extends Omit<ResearchServerInfo, 'enabled' | 'ready'> {
  url?: string
  command?: string
  args?: string[]
  /** Built from a saved key; without the key the server still works unless `needs` is set. */
  withKey?: (key: string) => { url?: string; headers?: Record<string, string> }
  on: boolean
}

export const RESEARCH_SERVERS: Entry[] = [
  {
    id: 'context7',
    name: 'Context7',
    what: 'Current docs and code examples for any library',
    url: 'https://mcp.context7.com/mcp',
    docs: 'https://github.com/upstash/context7',
    on: true
  },
  {
    id: 'deepwiki',
    name: 'DeepWiki',
    what: 'Ask questions about any public GitHub repo',
    url: 'https://mcp.deepwiki.com/mcp',
    docs: 'https://docs.devin.ai/work-with-devin/deepwiki-mcp',
    on: true
  },
  {
    id: 'exa',
    name: 'Exa',
    what: 'Semantic web search and clean full-text pages. With a key: multi-step deep research',
    url: 'https://mcp.exa.ai/mcp',
    docs: 'https://docs.exa.ai/reference/exa-mcp',
    key: 'exa',
    withKey: (k) => ({ url: 'https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa,web_search_advanced_exa,agent_run', headers: { 'x-api-key': k } }),
    on: true
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    what: 'Pages that need JavaScript, and PDFs and documents turned into text',
    url: 'https://mcp.firecrawl.dev/v2/mcp',
    docs: 'https://docs.firecrawl.dev/mcp-server',
    on: true
  },
  {
    id: 'arxiv',
    name: 'arXiv',
    what: 'Search, read and follow citations of papers (needs uv installed)',
    command: 'uvx',
    args: ['--from', 'arxiv-mcp-server[pdf]', 'arxiv-mcp-server'],
    docs: 'https://github.com/blazickjp/arxiv-mcp-server',
    on: false
  },
  {
    id: 'microsoft-learn',
    name: 'Microsoft Learn',
    what: 'Official Microsoft, Azure and Windows docs and code samples',
    url: 'https://learn.microsoft.com/api/mcp',
    docs: 'https://github.com/MicrosoftDocs/mcp',
    on: false
  },
  {
    id: 'huggingface',
    name: 'Hugging Face',
    what: 'Models, datasets, Spaces and papers on the Hub',
    url: 'https://huggingface.co/mcp',
    docs: 'https://huggingface.co/docs/hub/en/hf-mcp-server',
    on: false
  },
  {
    id: 'tavily',
    name: 'Tavily',
    what: 'Search, extract, crawl and deep research (free key)',
    url: 'https://mcp.tavily.com/mcp/',
    key: 'tavily',
    needs: true,
    withKey: (k) => ({ headers: { Authorization: `Bearer ${k}` } }),
    on: true
  },
  {
    id: 'jina',
    name: 'Jina',
    what: 'arXiv and SSRN search, PDF figures and tables, web search (free key)',
    url: 'https://mcp.jina.ai/v1',
    docs: 'https://github.com/jina-ai/MCP',
    key: 'jina',
    needs: true,
    withKey: (k) => ({ headers: { Authorization: `Bearer ${k}` } }),
    on: true
  }
]

export interface ResearchStored {
  /** Server id → on/off, for servers whose default the user changed. */
  servers: Record<string, boolean>
  /** Free API keys. They stay on this computer; clients only learn which are set. */
  keys: Partial<Record<ResearchKey, string>>
}

export const defaultResearch = (): ResearchStored => ({ servers: {}, keys: {} })

const isOn = (e: Entry, r: ResearchStored): boolean => r.servers[e.id] ?? e.on
const ready = (e: Entry, r: ResearchStored): boolean => !e.needs || !!(e.key && r.keys[e.key])

/** What Settings shows: every server, whether it's on, and whether it has what it needs. */
export function researchInfo(r: ResearchStored): ResearchServerInfo[] {
  return RESEARCH_SERVERS.map(({ id, name, what, docs, key, needs }) => {
    const e = RESEARCH_SERVERS.find((x) => x.id === id)!
    return { id, name, what, docs, key, needs, enabled: isOn(e, r), ready: isOn(e, r) && ready(e, r) }
  })
}

/** The servers a Research line starts with. */
export function researchServers(r: ResearchStored): McpServer[] {
  const out: McpServer[] = []
  for (const e of RESEARCH_SERVERS) {
    if (!isOn(e, r) || !ready(e, r)) continue
    const key = e.key ? r.keys[e.key] : undefined
    const k = key && e.withKey ? e.withKey(key) : {}
    if (e.url) out.push({ name: e.id, command: '', args: [], url: k.url ?? e.url, ...(k.headers ? { headers: k.headers } : {}) })
    else out.push({ name: e.id, command: e.command!, args: e.args ?? [] })
  }
  return out
}

export const RESEARCH_AGENTS = `# Research

This folder is for research, not a code project. Each question gets a short report.

## How to research

1. Restate the question in one line, then list the 3–6 sub-questions that answer it.
2. Search widely before reading deeply. Use more than one source type: your own web search, and the research tools this line was given (library docs with Context7, GitHub repos with DeepWiki, semantic search and full pages with Exa, JavaScript pages and PDFs with Firecrawl, papers with arXiv, deep research with Tavily or Exa when they're there).
3. Prefer primary sources: official docs, papers, source code, changelogs, filings. Note each source's date; say when something may be out of date.
4. When sources disagree, say so and say which you trust and why. Never invent a citation.

## The report

Save it as \`reports/YYYY-MM-DD-<short-topic>.md\` in this folder, and give the path at the end:

- **Answer**: the conclusion in 2–5 sentences.
- **Findings**: one short section per sub-question, each claim with a numbered citation.
- **Open questions**: what you couldn't settle, and how to settle it.
- **Sources**: numbered list with title, URL and date.
`
