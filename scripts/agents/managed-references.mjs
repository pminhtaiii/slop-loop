// Check the frozen PR text before any publication side effects, including retries.
export function assertTicketReferences(text, repo, issueByNumber) {
  const seen = new Set();
  const directive = /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\b\s*:?\s*/gi;
  const reference = /(?:(?:([\w.-]+\/[\w.-]+)?#)|https?:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/)(\d+)\b/iy;
  for (const match of text.matchAll(directive)) {
    reference.lastIndex = match.index + match[0].length;
    let ref;
    while ((ref = reference.exec(text))) {
      const [, qualified, linked, digits] = ref;
      const number = Number(digits);
      if ((qualified ?? linked ?? repo).toLowerCase() === repo.toLowerCase() && !seen.has(number)) {
        const issue = issueByNumber(number);
        if (issue?.number !== number || !(issue.body === null || typeof issue.body === 'string'))
          throw new Error('Cannot verify closing reference #' + digits + '. Use Refs #' + digits + '.');
        if (/<!-- paired-issue:sha256:[a-f0-9]{64} -->/i.test(issue.body))
          throw new Error('Managed ticket requires verified completion. Replace closing directive with Refs #' + digits + '.');
        seen.add(number);
      }
      const separator = /^\s*(?:,|and\b)\s*/i.exec(text.slice(reference.lastIndex));
      if (!separator) break;
      reference.lastIndex += separator[0].length;
    }
  }
}
