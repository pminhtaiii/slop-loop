/** Bind lazy, project-scoped read-only MCP and no-redirect GitHub REST ports.
 * REST supplies identity metadata omitted from MCP. Both ports must honor the signal.
 */
export function createGithubReader({ source, approved, get, api, ref = 'main' }) {
  const { project, repositoryId, commit } = source;
  const ids = new Map(Object.entries(approved));
  if (typeof get !== 'function' || typeof api !== 'function') throw Error('Missing GitHub reader');
  return async ({ project: requested, issue_number: number, method, page }, signal) => {
    signal.throwIfAborted();
    const issueId = ids.get(String(number));
    if (requested !== project || !issueId || !Number.isSafeInteger(number) || page !== 1 || !['get', 'get_comments'].includes(method)) throw Error('Unregistered GitHub read');
    const repo = await api('', signal);
    if (String(repo.id) !== repositoryId || repo.full_name !== project || repo.private !== true) throw Error('GitHub repository mismatch');
    const url = 'https://github.com/' + project + '/issues/' + number;
    const meta = await api('/issues/' + number, signal);
    if (String(meta.id) !== issueId || meta.html_url !== url || meta.pull_request || !Number.isSafeInteger(meta.comments) || meta.comments < 0 || meta.comments > 20)
      throw Error('GitHub issue mismatch');
    const version = meta.updated_at;
    signal.throwIfAborted();
    const data = await get('issue_read', { method, issue_number: number, ...(method === 'get_comments' ? { page, perPage: 20 } : {}) }, signal);
    if (method === 'get_comments') {
      if (!Array.isArray(data) || data.length !== meta.comments || data.some(row => row.html_url !== url + '#issuecomment-' + row.id)) throw Error('GitHub comment mismatch');
      const comments = data.map(row => ({ id: String(row.id), body: row.body }));
      return { url, issueId, version, page, comments, next: null, truncated: false };
    }
    if (
      data.number !== number ||
      data.html_url !== url ||
      data.title !== meta.title ||
      data.body !== meta.body ||
      (data.comments ?? 0) !== meta.comments ||
      Date.parse(data.updated_at) !== Date.parse(version)
    )
      throw Error('GitHub report mismatch');
    signal.throwIfAborted();
    const head = await get('get_commit', { sha: ref, include_diff: false }, signal);
    if (head.sha !== commit) throw Error('GitHub revision mismatch');
    return { kind: 'issue', url, repositoryId, commit, version, issueId, title: data.title, body: data.body, count: meta.comments, truncated: false };
  };
}
