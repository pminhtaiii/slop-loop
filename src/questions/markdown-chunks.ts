/** Hierarchical ATX Markdown section segmentation preserving fenced code blocks and breadcrumbs. */

export interface LineRange {
  readonly startLine: number;
  readonly endLine: number;
}

export interface MarkdownSection extends LineRange {
  readonly level: number;
  readonly headingPath: string | null;
  readonly paragraphs: readonly LineRange[];
}

export interface MarkdownSectionTreeNode extends MarkdownSection {
  readonly introEndLine: number | null;
  readonly introParagraphs: readonly LineRange[];
  readonly children: readonly MarkdownSectionTreeNode[];
}

interface HeadingFrame {
  readonly level: number;
  readonly title: string;
}

interface MutableTreeNode {
  readonly level: number;
  readonly startLine: number;
  endLine: number;
  readonly headingPath: string | null;
  introEndLine: number | null;
  readonly children: MutableTreeNode[];
}

const FENCE_OPEN_RE = /^\s*(```+|~~~+)/u;
const ATX_HEADING_RE = /^\s{0,3}(#{1,6})(?:\s+(.*?))?\s*$/u;
const MAX_HEADING_PATH_CHARS = 256;

function closingFenceFor(line: string, marker: string): boolean {
  const ch = marker[0];
  if (!ch) return false;
  const trimmed = line.trim();
  if (trimmed.length < marker.length) return false;
  for (const chAt of trimmed) {
    if (chAt !== ch) return false;
  }
  return true;
}

function cleanHeadingTitle(raw: string | undefined): string {
  if (!raw) return '';
  return raw.replace(/(?:\s+#+)?\s*$/u, '').trim();
}

function formatHeadingPath(stack: readonly HeadingFrame[]): string | null {
  if (stack.length === 0) return null;
  const parts = stack.map(frame => `${'#'.repeat(frame.level)} ${frame.title}`.trim());
  let start = 0;
  while (start < parts.length - 1 && parts.slice(start).join(' > ').length > MAX_HEADING_PATH_CHARS) {
    start++;
  }
  const joined = parts.slice(start).join(' > ');
  return joined.length <= MAX_HEADING_PATH_CHARS ? joined : joined.slice(0, MAX_HEADING_PATH_CHARS).trimEnd();
}

function splitParagraphs(lines: readonly string[], startLine: number, endLine: number): readonly LineRange[] {
  const ranges: { startLine: number; endLine: number }[] = [];
  let blockStart = startLine;
  let seenNonBlank = false;
  for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
    const isBlank = (lines[lineNo - 1] ?? '').trim().length === 0;
    if (!isBlank) {
      seenNonBlank = true;
      continue;
    }
    if (seenNonBlank) {
      ranges.push({ startLine: blockStart, endLine: lineNo });
      blockStart = lineNo + 1;
      seenNonBlank = false;
    }
  }
  if (blockStart <= endLine) {
    if (ranges.length > 0 && !seenNonBlank) {
      const prev = ranges[ranges.length - 1];
      if (prev) prev.endLine = endLine;
    } else {
      ranges.push({ startLine: blockStart, endLine });
    }
  }
  return ranges;
}

/** Splits Markdown lines into flat ATX heading sections, ignoring `#` inside fenced code blocks. */
export function splitMarkdownSections(lines: readonly string[]): readonly MarkdownSection[] {
  if (lines.length === 0) return [];
  const rawSections: { level: number; startLine: number; endLine: number; headingPath: string | null }[] = [];
  const stack: HeadingFrame[] = [];
  let activeFence: string | null = null;
  let sectionStart = 1;
  let sectionLevel = 0;
  let sectionHeading: string | null = null;
  let sawContentBeforeFirstHeading = false;

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    const line = lines[i] ?? '';
    if (activeFence !== null) {
      if (closingFenceFor(line, activeFence)) activeFence = null;
      sawContentBeforeFirstHeading = true;
      continue;
    }
    const fenceMatch = FENCE_OPEN_RE.exec(line);
    if (fenceMatch?.[1]) {
      activeFence = fenceMatch[1];
      sawContentBeforeFirstHeading = true;
      continue;
    }
    const headingMatch = ATX_HEADING_RE.exec(line);
    if (headingMatch?.[1]) {
      const level = headingMatch[1].length;
      const title = cleanHeadingTitle(headingMatch[2]);
      if (lineNo > sectionStart && (sectionHeading !== null || sawContentBeforeFirstHeading)) {
        rawSections.push({ level: sectionLevel, startLine: sectionStart, endLine: lineNo - 1, headingPath: sectionHeading });
        sectionStart = lineNo;
      } else if (lineNo === sectionStart && !sawContentBeforeFirstHeading) {
        sectionStart = 1;
      }
      while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= level) {
        stack.pop();
      }
      stack.push({ level, title });
      sectionLevel = level;
      sectionHeading = formatHeadingPath(stack);
      sawContentBeforeFirstHeading = true;
      continue;
    }
    if (line.trim().length > 0) sawContentBeforeFirstHeading = true;
  }

  if (sectionStart <= lines.length) {
    rawSections.push({ level: sectionLevel, startLine: sectionStart, endLine: lines.length, headingPath: sectionHeading });
  }

  return rawSections.map(section => ({
    ...section,
    paragraphs: splitParagraphs(lines, section.startLine, section.endLine),
  }));
}

function finalizeNode(lines: readonly string[], node: MutableTreeNode): MarkdownSectionTreeNode {
  return {
    level: node.level,
    startLine: node.startLine,
    endLine: node.endLine,
    headingPath: node.headingPath,
    introEndLine: node.introEndLine,
    introParagraphs: node.introEndLine !== null && node.introEndLine >= node.startLine ? splitParagraphs(lines, node.startLine, node.introEndLine) : [],
    paragraphs: splitParagraphs(lines, node.startLine, node.endLine),
    children: node.children.map(child => finalizeNode(lines, child)),
  };
}

/** Groups H1/H2 sections at root level while nesting H3+ subsections so compact H2 sections stay whole within bounds. */
export function splitMarkdownSectionTree(lines: readonly string[]): readonly MarkdownSectionTreeNode[] {
  const flatSections = splitMarkdownSections(lines);
  if (flatSections.length === 0) return [];
  const roots: MutableTreeNode[] = [];
  const activeChain: MutableTreeNode[] = [];

  for (const flat of flatSections) {
    const node: MutableTreeNode = {
      level: flat.level,
      startLine: flat.startLine,
      endLine: flat.endLine,
      headingPath: flat.headingPath,
      introEndLine: null,
      children: [],
    };
    if (flat.level <= 2) {
      activeChain.length = 0;
      roots.push(node);
      activeChain.push(node);
      continue;
    }
    while (activeChain.length > 0 && (activeChain[activeChain.length - 1]?.level ?? 0) >= flat.level) {
      activeChain.pop();
    }
    const parent = activeChain[activeChain.length - 1];
    if (parent && parent.level >= 1) {
      if (parent.introEndLine === null) parent.introEndLine = flat.startLine - 1;
      parent.children.push(node);
      for (const ancestor of activeChain) ancestor.endLine = flat.endLine;
      activeChain.push(node);
    } else {
      roots.push(node);
      activeChain.push(node);
    }
  }

  return roots.map(root => finalizeNode(lines, root));
}
