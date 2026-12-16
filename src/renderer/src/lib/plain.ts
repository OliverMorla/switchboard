/**
 * A message as one plain run of text, for a few lines of preview: code blocks become "[code]",
 * Markdown marks, links and headings go, and line breaks become spaces.
 */
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?(```|$)/g, ' [code] ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/^\s*\|?[-:| ]{3,}\|?\s*$/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
}
