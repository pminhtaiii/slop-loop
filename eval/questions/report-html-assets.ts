/** Self-contained CSS and DOM-safe script assets (textContent only, single-line rationale normalization) for HTML reports. */

export const REPORT_HTML_CSS = `
  :root { color-scheme: light; font-family: system-ui, -apple-system, Segoe UI, sans-serif; }
  body { margin: 0; padding: 20px; background: #f7f8fa; color: #161b22; line-height: 1.45; }
  header, section { background: #fff; border: 1px solid #d0d7de; border-radius: 8px; padding: 16px; margin-bottom: 16px; }
  h1, h2, h3 { margin: 0 0 10px 0; }
  .meta-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; font-size: 13px; }
  .card { background: #f6f8fa; border: 1px solid #d8dee4; border-radius: 6px; padding: 10px; }
  .filters { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  label { font-size: 13px; display: flex; flex-direction: column; gap: 4px; }
  select, input, textarea, button { font: inherit; padding: 6px 8px; border: 1px solid #afb8c1; border-radius: 6px; background: #fff; }
  button { cursor: pointer; background: #0969da; color: #fff; border-color: #0969da; font-weight: 600; }
  button.secondary { background: #fff; color: #161b22; border-color: #d0d7de; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td { border-bottom: 1px solid #d8dee4; padding: 8px; text-align: left; vertical-align: top; }
  tr:hover td { background: #f6f8fa; }
  .badge { display: inline-block; padding: 2px 6px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid transparent; }
  .b-pass { background: #dafbe1; color: #1a7f37; border-color: #aceebb; }
  .b-fail { background: #ffebe9; color: #cf222e; border-color: #ffcecb; }
  .b-pending-human { background: #fff8c5; color: #9a6700; border-color: #fae17d; }
  .b-not-run { background: #eaeef2; color: #57606a; border-color: #d0d7de; }
  .split-pane { display: grid; grid-template-columns: 1.1fr 1fr; gap: 16px; }
  pre { background: #f6f8fa; border: 1px solid #d8dee4; padding: 10px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; font-size: 12px; }
  @media (max-width: 960px) { .split-pane { grid-template-columns: 1fr; } }
`;

export const REPORT_HTML_SCRIPT = `
(() => {
  const dataEl = document.getElementById('campaign-data');
  if (!dataEl) return;
  const campaign = JSON.parse(dataEl.textContent || '{}');
  const el = (tag, cls, txt) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt !== undefined && txt !== null) node.textContent = String(txt);
    return node;
  };
  const normRationale = (raw) => {
    const clean = String(raw || '').replace(/[\\u0000-\\u001F\\u007F\\r\\n\\t]+/g, ' ').replace(/\\s+/g, ' ').trim();
    return (clean || 'Reviewed.').slice(0, 1024);
  };
  const keyOf = (e) => e.caseId + '#' + e.repetition;
  const targetsOf = (e) => (Array.isArray(e.adjudicationTargets) && e.adjudicationTargets.length > 0
    ? e.adjudicationTargets
    : e.adjudicationTarget
      ? [{ turnIndex: e.report?.observations?.[0]?.turnIndex ?? 0, outcome: e.report?.observations?.[0]?.outcome ?? e.status, sanitizedAnswer: e.sanitizedAnswer, claims: e.claims || [], citedSnippets: e.citedSnippets || [], ...e.adjudicationTarget }]
      : []);
  const targetKey = (e, t) => keyOf(e) + '#' + t.turnIndex;
  const adjudications = new Map();
  for (const e of campaign.entries || []) {
    for (const t of targetsOf(e)) {
      const obsGrade = (e.grade?.observations || []).find((og) => og.observationDigest === t.observationDigest) || e.grade?.observations?.[0];
      const ev = obsGrade?.semanticEvidence;
      const existingVerdict = obsGrade?.disposition === 'pass' || obsGrade?.disposition === 'fail' ? obsGrade.disposition : 'pending-human';
      adjudications.set(targetKey(e, t), {
        schemaVersion: 'question-human-adjudication/1',
        evaluatorId: ev?.evaluatorId || 'human-reviewer-1',
        reportDigest: t.reportDigest,
        caseDigest: t.caseDigest,
        observationDigest: t.observationDigest,
        rubricDigest: t.rubricDigest,
        verdict: existingVerdict,
        rationale: ev?.rationale || '',
      });
    }
  }
  const effectiveDisp = (e) => {
    const ts = targetsOf(e);
    if (ts.length === 0) return e.grade?.disposition || e.status;
    const vs = ts.map((t) => adjudications.get(targetKey(e, t))?.verdict || 'pending-human');
    if (vs.includes('fail') || e.grade?.disposition === 'fail') return 'fail';
    if (vs.includes('pending-human')) return 'pending-human';
    return e.grade?.disposition || 'pass';
  };

  const hdr = document.getElementById('summary-cards');
  if (hdr) {
    const overall = (campaign.disaggregated || []).find((b) => b.dimension === 'overall');
    const cards = [
      ['Campaign', (campaign.experimentId || '') + ' (' + (campaign.mode || '') + ')'],
      ['Model / Profile', (campaign.modelId || '') + ' / ' + (campaign.profileId || '')],
      ['Status', (campaign.status || '') + (campaign.pauseReason ? ' — ' + campaign.pauseReason : '')],
      ['Observed / Not-Run', overall ? overall.observed + ' observed / ' + overall.notRun + ' not-run' : '-'],
      ['Det. Pass / Pending Human', overall ? overall.deterministicPass + ' det pass / ' + overall.pendingHuman + ' pending' : '-'],
      ['Limits (Controlled)', campaign.controlledLimitsEvidence ? campaign.controlledLimitsEvidence.caseIds.join(', ') + ': ' + campaign.controlledLimitsEvidence.disposition : '-'],
    ];
    for (const [k, v] of cards) {
      const c = el('div', 'card');
      c.appendChild(el('strong', '', k + ': '));
      c.appendChild(el('span', '', v));
      hdr.appendChild(c);
    }
  }

  const ragasSection = document.getElementById('ragas-summary');
  const ragasMetrics = [
    ['contextPrecision', 'Context Precision'],
    ['contextRecall', 'Context Recall'],
    ['faithfulness', 'Faithfulness'],
    ['responseRelevancy', 'Response Relevancy'],
    ['factualCorrectness', 'Factual Correctness'],
  ];
  const ragasByTurn = new Map();
  if (campaign.ragas) {
    for (const rt of campaign.ragas.turns || []) {
      ragasByTurn.set(rt.caseId + '#' + rt.repetition + '#' + rt.turnIndex, rt);
    }
    if (ragasSection) {
      ragasSection.hidden = false;
      ragasSection.appendChild(el('h2', '', 'Ragas Supplemental Evaluation (Advisory Only — Does Not Replace Deterministic / Human Gates)'));
      const ev = campaign.ragas.evaluator || {};
      ragasSection.appendChild(el('p', '', 'Evaluator: ' + (ev.provider || '-') + ' / ' + (ev.model || '-') + ' | Embedding: ' + (ev.embeddingModel || '-') + ' | Ragas: ' + (ev.ragasVersion || '-') + ' | Schema: ' + (campaign.ragas.schemaVersion || '')));
      const fmtSum = (s) => !s ? '-' : (s.mean !== null ? s.mean.toFixed(3) + ' (n=' + s.evaluatedCount + ', min=' + s.min.toFixed(3) + ', max=' + s.max.toFixed(3) + ')' : 'n/a (na=' + s.notApplicableCount + ', nr=' + s.notRunCount + ', err=' + s.errorCount + ')');
      const rGrid = el('div', 'meta-grid');
      for (const [mk, label] of ragasMetrics) {
        const card = el('div', 'card');
        card.appendChild(el('strong', '', label + ': '));
        card.appendChild(el('span', '', fmtSum(campaign.ragas.overall?.[mk])));
        rGrid.appendChild(card);
      }
      ragasSection.appendChild(rGrid);
      const buckets = campaign.ragas.byDimension || [];
      if (buckets.length > 0) {
        const tbl = el('table');
        const thead = el('thead');
        const htr = el('tr');
        for (const h of ['Dimension', 'Key', 'Turns (Ev/NA/NR/Err)', 'Ctx Prec', 'Ctx Rec', 'Faith', 'Resp Rel', 'Fact Corr']) htr.appendChild(el('th', '', h));
        thead.appendChild(htr);
        tbl.appendChild(thead);
        const tb = el('tbody');
        for (const b of buckets) {
          const btr = el('tr');
          btr.appendChild(el('td', '', b.dimension));
          btr.appendChild(el('td', '', b.key));
          btr.appendChild(el('td', '', b.totalTurns + ' (' + b.evaluatedTurns + '/' + b.notApplicableTurns + '/' + b.notRunTurns + '/' + b.errorTurns + ')'));
          for (const [mk] of ragasMetrics) {
            const ms = b.metrics?.[mk];
            btr.appendChild(el('td', '', ms && ms.mean !== null ? ms.mean.toFixed(3) : '-'));
          }
          tb.appendChild(btr);
        }
        tbl.appendChild(tb);
        ragasSection.appendChild(tbl);
      }
    }
  }

  const fSplit = document.getElementById('f-split');
  const fCat = document.getElementById('f-cat');
  const fBand = document.getElementById('f-band');
  const fRep = document.getElementById('f-rep');
  const fStatus = document.getElementById('f-status');
  const fSearch = document.getElementById('f-search');
  const evalInput = document.getElementById('evaluator-id');

  const fillOpts = (sel, vals) => {
    if (!sel) return;
    for (const v of Array.from(new Set(vals))) {
      const opt = el('option', '', v);
      opt.value = v;
      sel.appendChild(opt);
    }
  };
  fillOpts(fSplit, (campaign.entries || []).map((e) => e.split));
  fillOpts(fCat, (campaign.entries || []).map((e) => e.category));
  fillOpts(fBand, (campaign.entries || []).map((e) => e.sizeBand));
  fillOpts(fRep, (campaign.entries || []).map((e) => String(e.repetition)));

  const tbody = document.getElementById('entry-rows');
  const detail = document.getElementById('detail-pane');
  let activeKey = null;

  function renderDetail(e) {
    if (!detail) return;
    detail.replaceChildren();
    detail.appendChild(el('h3', '', e.caseId + ' (Rep ' + e.repetition + ') — ' + e.split + ' / ' + e.category + ' / ' + e.sizeBand));
    detail.appendChild(el('p', '', 'Latency: ' + (e.latencyMs ?? '-') + ' ms | Pacing wait: ' + (e.rateLimitWaitMs ?? 0) + ' ms | Calls/In/Out: ' + (e.turnUsage ? e.turnUsage.calls + '/' + e.turnUsage.inputTokens + '/' + e.turnUsage.outputTokens : '-')));
    detail.appendChild(el('strong', '', 'Question(s):'));
    detail.appendChild(el('pre', '', (e.questions || []).join('\\n---\\n')));
    detail.appendChild(el('strong', '', 'Expected Facts & Outcomes (' + (e.expectedOutcomes || []).join(', ') + '):'));
    detail.appendChild(el('pre', '', (e.expectedFacts || []).join('\\n') || '(none)'));
    const targets = targetsOf(e);
    if (targets.length === 0) {
      detail.appendChild(el('strong', '', 'Sanitized Answer (' + e.reasonCode + '):'));
      detail.appendChild(el('pre', '', e.sanitizedAnswer || '[No answer / not-run]'));
    }
    for (const t of targets) {
      const turnBox = el('div', 'card');
      turnBox.appendChild(el('strong', '', 'Turn ' + t.turnIndex + ' (' + (t.outcome || e.reasonCode) + ')'));
      turnBox.appendChild(el('pre', '', t.sanitizedAnswer || '[No answer / not-run]'));
      const supText = (t.suppliedContexts || []).map((s) => s.path + ':' + s.startLine + '-' + s.endLine + ' [' + s.evidenceId + ']\\n' + s.excerpt).join('\\n\\n');
      if (supText) {
        turnBox.appendChild(el('strong', '', 'Supplied Contexts to Gemini (' + t.suppliedContexts.length + '):'));
        turnBox.appendChild(el('pre', '', supText));
      }
      const snipText = (t.citedSnippets || []).map((s) => s.path + ':' + s.startLine + '-' + s.endLine + ' [' + s.evidenceId + ']\\n' + s.excerpt).join('\\n\\n');
      turnBox.appendChild(el('strong', '', 'Cited Evidence Snippets:'));
      turnBox.appendChild(el('pre', '', snipText || '(none)'));
      const rt = ragasByTurn.get(targetKey(e, t));
      if (rt) {
        turnBox.appendChild(el('strong', '', 'Ragas Supplemental Metrics (' + rt.status + (rt.reason ? ': ' + rt.reason : '') + '):'));
        const rLines = ragasMetrics.map(([mk, label]) => {
          const cell = rt.metrics?.[mk];
          if (!cell) return label + ': -';
          const scoreStr = cell.score !== null && cell.score !== undefined ? cell.score.toFixed(4) : cell.status;
          return label + ': ' + scoreStr + (cell.reason ? ' (' + cell.reason + ')' : '');
        }).join('\\n');
        turnBox.appendChild(el('pre', '', rLines));
      }
      const adj = adjudications.get(targetKey(e, t));
      if (adj) {
        turnBox.appendChild(el('strong', '', 'Manual Human Adjudication (Turn ' + t.turnIndex + '):'));
        const sel = el('select');
        for (const v of ['pending-human', 'pass', 'fail']) {
          const o = el('option', '', v);
          o.value = v;
          if (adj.verdict === v) o.selected = true;
          sel.appendChild(o);
        }
        const ta = el('textarea');
        ta.rows = 3;
        ta.style.width = '100%';
        ta.placeholder = 'Enter single-line adjudication rationale (<= 1024 bytes)...';
        ta.value = adj.rationale || '';
        sel.addEventListener('change', () => { adj.verdict = sel.value; renderRows(); });
        ta.addEventListener('input', () => { adj.rationale = ta.value; });
        turnBox.appendChild(document.createElement('br'));
        turnBox.appendChild(sel);
        turnBox.appendChild(document.createElement('br'));
        turnBox.appendChild(ta);
      }
      detail.appendChild(turnBox);
    }
    detail.appendChild(el('strong', '', 'Deterministic Checks:'));
    const dims = e.grade?.dimensions || {};
    const dimSummary = Object.entries(dims).map(([k, v]) => k + ': ' + v.disposition + ' (' + v.reasonCode + ')').join('\\n');
    detail.appendChild(el('pre', '', dimSummary));
  }

  function renderRows() {
    if (!tbody) return;
    tbody.replaceChildren();
    const sVal = fSplit?.value || '';
    const cVal = fCat?.value || '';
    const bVal = fBand?.value || '';
    const rVal = fRep?.value || '';
    const stVal = fStatus?.value || '';
    const qVal = (fSearch?.value || '').toLowerCase();
    for (const e of campaign.entries || []) {
      const disp = effectiveDisp(e);
      if (sVal && e.split !== sVal) continue;
      if (cVal && e.category !== cVal) continue;
      if (bVal && e.sizeBand !== bVal) continue;
      if (rVal && String(e.repetition) !== rVal) continue;
      if (stVal && disp !== stVal) continue;
      if (qVal && !e.caseId.toLowerCase().includes(qVal) && !(e.questions || []).join(' ').toLowerCase().includes(qVal)) continue;
      const tr = el('tr');
      tr.appendChild(el('td', '', e.caseId));
      tr.appendChild(el('td', '', String(e.repetition)));
      tr.appendChild(el('td', '', e.split));
      tr.appendChild(el('td', '', e.category));
      tr.appendChild(el('td', '', e.sizeBand));
      const tdDisp = el('td');
      tdDisp.appendChild(el('span', 'badge b-' + disp, disp));
      tr.appendChild(tdDisp);
      tr.appendChild(el('td', '', (e.latencyMs ?? '-') + ' ms'));
      tr.appendChild(el('td', '', (e.rateLimitWaitMs ?? 0) + ' ms'));
      tr.appendChild(el('td', '', e.turnUsage ? e.turnUsage.calls + ' (' + (e.turnUsage.inputTokens + e.turnUsage.outputTokens) + 't)' : '-'));
      const entryRagas = targetsOf(e).map((t) => ragasByTurn.get(targetKey(e, t))).filter(Boolean);
      const ragasLabel = entryRagas.length === 0 ? '-' : entryRagas.map((rt) => {
        if (rt.status !== 'evaluated') return 'T' + rt.turnIndex + ':' + rt.status;
        const vals = ragasMetrics.map(([mk]) => rt.metrics?.[mk]?.score).filter((v) => typeof v === 'number');
        const avg = vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2) : '-';
        return 'T' + rt.turnIndex + ':' + avg;
      }).join(', ');
      tr.appendChild(el('td', '', ragasLabel));
      tr.addEventListener('click', () => { activeKey = keyOf(e); renderDetail(e); });
      tbody.appendChild(tr);
      if (activeKey === null) { activeKey = keyOf(e); renderDetail(e); }
    }
  }

  for (const ctrl of [fSplit, fCat, fBand, fRep, fStatus, fSearch]) ctrl?.addEventListener('input', renderRows);
  document.getElementById('export-btn')?.addEventListener('click', () => {
    const evaluatorId = (evalInput?.value || 'human-reviewer-1').trim() || 'human-reviewer-1';
    const out = Array.from(adjudications.values()).map((a) => ({
      schemaVersion: a.schemaVersion,
      evaluatorId,
      reportDigest: a.reportDigest,
      caseDigest: a.caseDigest,
      observationDigest: a.observationDigest,
      rubricDigest: a.rubricDigest,
      verdict: a.verdict,
      rationale: normRationale(a.rationale),
    }));
    const blob = new Blob([JSON.stringify(out, null, 2) + '\\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'human-adjudications.json';
    link.click();
    URL.revokeObjectURL(url);
  });
  renderRows();
})();
`;
