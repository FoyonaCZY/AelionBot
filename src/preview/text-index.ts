/** The text of a rendered document as one string, and the way back from a place in it to the page. */
export function textIndex(root: Element) {
  const nodes: Array<{ node: Text; at: number }> = [],
    walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) =>
        node.parentElement?.closest('[aria-hidden="true"],button,style')
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    });
  let text = '',
    block: Element | null | undefined;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const owner = node.parentElement!.closest('p,li,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote,[data-line]');
    // Words in two paragraphs never read as one.
    if (block !== undefined && owner !== block) text += '\n';
    block = owner;
    nodes.push({ node, at: text.length });
    text += node.data;
  }
  const point = (offset: number, end: boolean) => {
    let low = 0,
      high = nodes.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (nodes[middle].at < offset || (!end && nodes[middle].at === offset)) low = middle;
      else high = middle - 1;
    }
    const { node, at } = nodes[low];
    return [node, Math.max(0, Math.min(node.length, offset - at))] as const;
  };
  return {
    text,
    range(from: number, to: number) {
      const range = document.createRange();
      range.setStart(...point(from, false));
      range.setEnd(...point(to, true));
      return range;
    },
  };
}
/** Where `query` appears in a text, ignoring case; runs of spaces and line breaks match each other. */
export function textMatches(text: string, query: string, limit = 5000) {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const pattern = new RegExp(words.map((word) => word.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')).join('\\s+'), 'gi'),
    found: Array<{ from: number; to: number }> = [];
  for (const match of text.matchAll(pattern)) {
    found.push({ from: match.index, to: match.index + match[0].length });
    if (found.length >= limit) break;
  }
  return found;
}
