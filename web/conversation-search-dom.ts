import { findConversationSearchMatches } from "./conversation-search";

export const CONVERSATION_SEARCH_HIGHLIGHT = "conversation-search";
export const CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT =
  "conversation-search-active";

/** Text that is UI chrome, hidden, or not part of the message itself. */
const EXCLUDED_SELECTOR = [
  "script",
  "style",
  "template",
  "noscript",
  "textarea",
  "input",
  "select",
  "button",
  "svg",
  ".katex-mathml",
  "[data-search-ignore]",
  "[hidden]",
].join(", ");

/** Content that is only partly rendered until the reader expands it. */
const COLLAPSED_SELECTOR = "[data-search-collapsed], details:not([open])";

const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "FORM",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TFOOT",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

/** A rendered occurrence, stored as offsets so it can become any range. */
export interface ConversationSearchDomMatch {
  startContainer: Text;
  startOffset: number;
  endContainer: Text;
  endOffset: number;
}

export interface ConversationSearchUnitTarget {
  blockIndex: number | null;
  excludedBlockIndexes: readonly number[];
}

export interface ConversationSearchUnitScan {
  region: HTMLElement;
  /** False while part of the unit is collapsed; its matches are not final. */
  complete: boolean;
  matches: ConversationSearchDomMatch[];
}

/** Per-scan caches, shared by every unit scanned in one pass. */
export interface ConversationSearchScanCache {
  visibility: Map<Element, boolean>;
}

export function createConversationSearchScanCache(): ConversationSearchScanCache {
  return { visibility: new Map() };
}

/** Maps each rendered entry key to the root holding its message content. */
export function collectConversationSearchMessageRoots(
  contentRoot: ParentNode,
): Map<string, HTMLElement> {
  const roots = new Map<string, HTMLElement>();
  for (const entry of contentRoot.querySelectorAll<HTMLElement>(
    "[data-search-entry]",
  )) {
    const entryKey = entry.getAttribute("data-search-entry");
    if (!entryKey || roots.has(entryKey)) {
      continue;
    }
    roots.set(
      entryKey,
      entry.querySelector<HTMLElement>("[data-search-message]") ?? entry,
    );
  }
  return roots;
}

function findUnitRegion(
  messageRoot: HTMLElement,
  target: ConversationSearchUnitTarget,
): HTMLElement | null {
  if (target.blockIndex === null) {
    return messageRoot;
  }
  return messageRoot.querySelector<HTMLElement>(
    `[data-search-block-index="${target.blockIndex}"]`,
  );
}

function createSkipPredicate(
  target: ConversationSearchUnitTarget,
): (element: Element) => boolean {
  if (target.blockIndex !== null || target.excludedBlockIndexes.length === 0) {
    return () => false;
  }
  const excluded = new Set(target.excludedBlockIndexes.map(String));
  return (element) => {
    const blockIndex = element.getAttribute("data-search-block-index");
    return blockIndex !== null && excluded.has(blockIndex);
  };
}

function isInsideSkipped(
  element: Element,
  region: Element,
  isSkipped: (element: Element) => boolean,
): boolean {
  for (
    let current: Element | null = element;
    current && current !== region;
    current = current.parentElement
  ) {
    if (isSkipped(current) || current.matches(EXCLUDED_SELECTOR)) {
      return true;
    }
  }
  return false;
}

function isRegionComplete(
  region: HTMLElement,
  isSkipped: (element: Element) => boolean,
): boolean {
  if (region.matches("[data-search-collapsed]")) {
    return false;
  }
  for (const element of region.querySelectorAll(COLLAPSED_SELECTOR)) {
    if (!isInsideSkipped(element, region, isSkipped)) {
      return false;
    }
  }
  return true;
}

function isElementRendered(
  element: Element,
  cache: ConversationSearchScanCache,
): boolean {
  const cached = cache.visibility.get(element);
  if (cached !== undefined) {
    return cached;
  }
  const rendered =
    typeof element.checkVisibility === "function"
      ? element.checkVisibility()
      : element.getClientRects().length > 0;
  cache.visibility.set(element, rendered);
  return rendered;
}

function getBlockAncestor(node: Node, region: Element): Element | null {
  for (
    let current = node.parentElement;
    current && current !== region;
    current = current.parentElement
  ) {
    if (BLOCK_TAGS.has(current.tagName)) {
      return current;
    }
  }
  return null;
}

/**
 * Collects a region's visible text as fragments. Text in different block
 * elements is separated by a newline, which a search query never contains,
 * so a match cannot run from one paragraph or message part into the next.
 */
function collectRegionFragments(
  region: HTMLElement,
  isSkipped: (element: Element) => boolean,
): { fragments: string[]; nodes: (Text | null)[] } {
  const fragments: string[] = [];
  const nodes: (Text | null)[] = [];
  // Skipped chrome (a button, a nested block) also breaks the text.
  let skippedSinceLastText = false;
  const documentRef = region.ownerDocument;
  const walker = documentRef.createTreeWalker(
    region,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode(node) {
        if (node.nodeType === Node.TEXT_NODE) {
          return (node as Text).data.length > 0
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        }
        const element = node as Element;
        if (element.matches(EXCLUDED_SELECTOR) || isSkipped(element)) {
          skippedSinceLastText = true;
          return NodeFilter.FILTER_REJECT;
        }
        return element.tagName === "BR"
          ? NodeFilter.FILTER_ACCEPT
          : NodeFilter.FILTER_SKIP;
      },
    },
  );

  let previousBlock: Element | null | undefined;
  const pushSeparator = () => {
    if (fragments.length > 0 && nodes[nodes.length - 1] !== null) {
      fragments.push("\n");
      nodes.push(null);
    }
  };

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType !== Node.TEXT_NODE) {
      pushSeparator();
      continue;
    }
    const block = getBlockAncestor(node, region);
    if (
      skippedSinceLastText ||
      (previousBlock !== undefined && block !== previousBlock)
    ) {
      pushSeparator();
    }
    skippedSinceLastText = false;
    previousBlock = block;
    fragments.push((node as Text).data);
    nodes.push(node as Text);
  }

  return { fragments, nodes };
}

/**
 * Finds the rendered matches of one unit. Returns null when the unit's
 * region is not in the DOM.
 */
export function scanConversationSearchUnit(
  messageRoot: HTMLElement,
  target: ConversationSearchUnitTarget,
  normalizedQuery: string,
  cache: ConversationSearchScanCache,
): ConversationSearchUnitScan | null {
  const region = findUnitRegion(messageRoot, target);
  if (!region) {
    return null;
  }

  const isSkipped = createSkipPredicate(target);
  const complete = isRegionComplete(region, isSkipped);
  if (!complete || normalizedQuery.length === 0) {
    return { region, complete, matches: [] };
  }

  const { fragments, nodes } = collectRegionFragments(region, isSkipped);
  const matches: ConversationSearchDomMatch[] = [];
  for (const match of findConversationSearchMatches(
    fragments,
    normalizedQuery,
  )) {
    const startContainer = nodes[match.startFragmentIndex];
    const endContainer = nodes[match.endFragmentIndex];
    if (!startContainer || !endContainer) {
      continue;
    }
    const startElement = startContainer.parentElement;
    if (!startElement || !isElementRendered(startElement, cache)) {
      continue;
    }
    matches.push({
      startContainer,
      startOffset: match.startOffset,
      endContainer,
      endOffset: match.endOffset,
    });
  }

  return { region, complete, matches };
}

export function createConversationSearchRange(
  match: ConversationSearchDomMatch,
): Range | null {
  if (!match.startContainer.isConnected || !match.endContainer.isConnected) {
    return null;
  }
  try {
    const range = match.startContainer.ownerDocument.createRange();
    range.setStart(match.startContainer, match.startOffset);
    range.setEnd(match.endContainer, match.endOffset);
    return range;
  } catch {
    return null;
  }
}

function createStaticRange(
  match: ConversationSearchDomMatch,
): AbstractRange | null {
  try {
    return new StaticRange(match);
  } catch {
    return createConversationSearchRange(match);
  }
}

interface HighlightOwnerState {
  matches: readonly ConversationSearchDomMatch[];
  active: ConversationSearchDomMatch | null;
}

const highlightOwners = new Map<string, HighlightOwnerState>();
let matchHighlight: Highlight | null = null;
let activeHighlight: Highlight | null = null;

function getHighlightRegistry(): HighlightRegistry | null {
  if (
    typeof CSS === "undefined" ||
    !("highlights" in CSS) ||
    typeof Highlight !== "function" ||
    typeof StaticRange !== "function"
  ) {
    return null;
  }
  return CSS.highlights;
}

function syncHighlights(): void {
  const registry = getHighlightRegistry();
  if (!registry) {
    return;
  }

  matchHighlight ??= new Highlight();
  activeHighlight ??= new Highlight();
  activeHighlight.priority = 1;
  matchHighlight.clear();
  activeHighlight.clear();

  for (const owner of highlightOwners.values()) {
    for (const match of owner.matches) {
      if (match === owner.active) {
        continue;
      }
      const range = createStaticRange(match);
      if (range) {
        matchHighlight.add(range);
      }
    }
    if (owner.active) {
      const range = createStaticRange(owner.active);
      if (range) {
        activeHighlight.add(range);
      }
    }
  }

  if (matchHighlight.size > 0) {
    registry.set(CONVERSATION_SEARCH_HIGHLIGHT, matchHighlight);
  } else {
    registry.delete(CONVERSATION_SEARCH_HIGHLIGHT);
  }
  if (activeHighlight.size > 0) {
    registry.set(CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT, activeHighlight);
  } else {
    registry.delete(CONVERSATION_SEARCH_ACTIVE_HIGHLIGHT);
  }
}

/**
 * Paints one view's matches with the CSS Custom Highlight API. The DOM is
 * never modified, so React keeps owning every text node it rendered.
 */
export function setConversationSearchHighlights(
  ownerId: string,
  matches: readonly ConversationSearchDomMatch[],
  active: ConversationSearchDomMatch | null,
): void {
  if (matches.length === 0 && !active) {
    if (!highlightOwners.delete(ownerId)) {
      return;
    }
  } else {
    highlightOwners.set(ownerId, { matches, active });
  }
  syncHighlights();
}

export function clearConversationSearchHighlights(ownerId: string): void {
  if (highlightOwners.delete(ownerId)) {
    syncHighlights();
  }
}
