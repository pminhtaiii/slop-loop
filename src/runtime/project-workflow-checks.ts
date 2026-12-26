/** Recognize a limited block-style jobs.<job>.steps subset. Never interpret shell or YAML escapes. */
function closesQuote(text: string, quote: string) {
  for (let i = 0; i < text.length; i++) {
    if (quote === '"' && text[i] === '\\') i++;
    else if (text[i] === quote) {
      if (quote === "'" && text[i + 1] === "'") i++;
      else return true;
    }
  }
  return false;
}

export function* workflowCommands(text: string): Generator<string> {
  const parents: { indent: number; key: string }[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const item = line.startsWith('- ');
    while ((parents.at(-1)?.indent ?? -1) >= indent) {
      const parent = parents.at(-1);
      if (item && parent?.key === 'steps' && parent.indent === indent) break;
      parents.pop();
    }
    if (item) parents.push({ indent, key: '-' });
    const field = item ? line.slice(2).trimStart() : line;
    const column = indent + line.length - field.length;
    if (/^[\w.-]+:\s*(?:#.*)?$/u.test(field)) {
      parents.push({ indent: column, key: field.slice(0, field.indexOf(':')) });
      continue;
    }
    const value = field.slice(field.indexOf(':') + 1).trimStart();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && !closesQuote(value.slice(1), quote)) {
      while (++i < lines.length && !closesQuote(lines[i] ?? '', quote)) {
        /* Skip quoted continuations regardless of indentation. */
      }
      continue;
    }
    const body: string[] = [];
    while (i + 1 < lines.length) {
      const next = lines[i + 1] ?? '';
      if (next.trim() && next.length - next.trimStart().length <= column) break;
      if (next.trim()) body.push(next.trim());
      i++;
    }
    if (
      parents.length !== 4 ||
      parents[0]?.key !== 'jobs' ||
      parents[0].indent !== 0 ||
      parents[2]?.key !== 'steps' ||
      parents[3]?.key !== '-' ||
      column !== parents[3].indent + 2 ||
      !field.startsWith('run: ')
    )
      continue;
    if (/^[|>][-+]?(?: +#.*)?$/u.test(value)) {
      if (body.length === 1) yield body[0] ?? '';
    } else if (!body.length) yield /^(["'])(.+)\1$/u.exec(value)?.[2] ?? value;
  }
}
