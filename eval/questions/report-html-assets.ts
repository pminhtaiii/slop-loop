/** DOM-safe client script (textContent only, Vietnamese UI + original-content toggle) for HTML reports. */

export const REPORT_HTML_ASSETS_SCRIPT = `
(() => {
  const dataEl = document.getElementById('campaign-data');
  if (!dataEl) return;
  const campaign = JSON.parse(dataEl.textContent || '{}');
  const viMap = (campaign.displayVi && campaign.displayVi.translations) || {};
  let langMode = 'vi';
  const fieldOverrides = new Map();

  const el = (tag, cls, txt) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (txt !== undefined && txt !== null) node.textContent = String(txt);
    return node;
  };
  const normRationale = (raw) => {
    const clean = String(raw || '').replace(/[\\u0000-\\u001F\\u007F\\r\\n\\t]+/g, ' ').replace(/\\s+/g, ' ').trim();
    return (clean || 'Da kiem tra.').slice(0, 1024);
  };
  const dispVi = { pass: 'Đạt (pass)', fail: 'Không đạt (fail)', 'pending-human': 'Chờ chấm (pending-human)', 'not-run': 'Chưa chạy (not-run)' };
  const statusVi = { evaluated: 'Đã chấm', 'not-applicable': 'Không áp dụng', 'not-run': 'Chưa chạy', error: 'Lỗi' };
  const keyOf = (e) => e.caseId + '#' + e.repetition;
  const targetsOf = (e) => (Array.isArray(e.adjudicationTargets) && e.adjudicationTargets.length > 0
    ? e.adjudicationTargets
    : e.adjudicationTarget
      ? [{ turnIndex: e.report?.observations?.[0]?.turnIndex ?? 0, outcome: e.report?.observations?.[0]?.outcome ?? e.status, sanitizedAnswer: e.sanitizedAnswer, claims: e.claims || [], citedSnippets: e.citedSnippets || [], ...e.adjudicationTarget }]
      : []);
  const targetKey = (e, t) => keyOf(e) + '#' + t.turnIndex;

  const translateLine = (raw) => {
    const k = String(raw || '').trim();
    return k && typeof viMap[k] === 'string' ? viMap[k] : null;
  };
  const translateBlock = (items) => {
    const list = (items || []).map((s) => String(s || '')).filter(Boolean);
    if (list.length === 0) return { orig: '(không có)', vi: '(không có)', hasVi: true };
    const orig = list.join('\\n---\\n');
    let anyVi = false;
    const vi = list.map((s) => {
      const t = translateLine(s);
      if (t) { anyVi = true; return t; }
      return s;
    }).join('\\n---\\n');
    return { orig, vi, hasVi: anyVi };
  };

  function appendToggleTextBlock(parent, fieldId, label, origText, viText, hasVi) {
    const row = el('div', 'field-hdr');
    const left = el('strong', '', label);
    row.appendChild(left);
    const defaultShowVi = langMode === 'vi' && hasVi;
    const showVi = fieldOverrides.has(fieldId) ? fieldOverrides.get(fieldId) : defaultShowVi;
    const pre = el('pre', '', showVi ? viText : origText);
    if (hasVi && origText !== viText) {
      const btn = el('button', 'secondary', showVi ? 'Xem bản gốc' : 'Xem tiếng Việt');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        const next = !showVi;
        fieldOverrides.set(fieldId, next);
        btn.textContent = next ? 'Xem bản gốc' : 'Xem tiếng Việt';
        pre.textContent = next ? viText : origText;
      });
      row.appendChild(btn);
    } else if (langMode === 'vi' && !hasVi && origText !== '(không có)') {
      row.appendChild(el('span', 'muted', '(Hiển thị bản gốc)'));
    }
    parent.appendChild(row);
    parent.appendChild(pre);
  }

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

  const pauseBanner = document.getElementById('pause-banner');
  if (pauseBanner && (campaign.pauseReason || campaign.pauseDetail)) {
    pauseBanner.hidden = false;
    pauseBanner.textContent = 'Chiến dịch đang tạm dừng (' + (campaign.pauseReason || 'paused') + '): ' + (campaign.pauseDetail || 'Kiểm tra checkpoint và tiếp tục bằng --resume.');
  }

  const hdr = document.getElementById('summary-cards');
  if (hdr) {
    const overall = (campaign.disaggregated || []).find((b) => b.dimension === 'overall');
    const cards = [
      ['Chiến dịch', (campaign.experimentId || '') + ' (' + (campaign.mode || '') + ')'],
      ['Mô hình / Ngân sách', (campaign.modelId || '') + ' / ' + (campaign.profileId || '')],
      ['Trạng thái chiến dịch', (campaign.status === 'completed' ? 'Hoàn tất' : 'Tạm dừng (' + (campaign.pauseReason || '') + ')')],
      ['Đã chạy / Chưa chạy', overall ? overall.observed + ' đã chạy / ' + overall.notRun + ' chưa chạy' : '-'],
      ['Kiểm tra tự động / Chờ chấm', overall ? overall.deterministicPass + ' đạt tự động / ' + overall.pendingHuman + ' chờ chấm' : '-'],
      ['Case giới hạn (Controlled)', campaign.controlledLimitsEvidence ? campaign.controlledLimitsEvidence.caseIds.join(', ') + ': ' + campaign.controlledLimitsEvidence.disposition : '-'],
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
    ['contextPrecision', 'Context Precision (Chính xác ngữ cảnh)'],
    ['contextRecall', 'Context Recall (Bao phủ ngữ cảnh)'],
    ['faithfulness', 'Faithfulness (Trung thực)'],
    ['responseRelevancy', 'Response Relevancy (Liên quan câu hỏi)'],
    ['factualCorrectness', 'Factual Correctness (Đúng sự kiện)'],
  ];
  const ragasByTurn = new Map();
  if (campaign.ragas) {
    for (const rt of campaign.ragas.turns || []) {
      ragasByTurn.set(rt.caseId + '#' + rt.repetition + '#' + rt.turnIndex, rt);
    }
    if (ragasSection) {
      ragasSection.hidden = false;
      ragasSection.appendChild(el('h2', '', 'Đánh giá bổ trợ Ragas (Chỉ tham khảo — không thay thế kiểm tra tự động hay chấm thủ công)'));
      if (campaign.ragas.status === 'paused') {
        ragasSection.appendChild(el('div', 'err-box', 'Ragas tạm dừng (' + (campaign.ragas.pauseReason || 'rate-limit') + '). Chạy lại lệnh Ragas với --resume để chấm tiếp phần còn lại.'));
      }
      const ev = campaign.ragas.evaluator || {};
      ragasSection.appendChild(el('p', '', 'Mô hình chấm: ' + (ev.provider || '-') + ' / ' + (ev.model || '-') + ' | Nhúng (Embedding): ' + (ev.embeddingModel || '-') + ' | Phiên bản Ragas: ' + (ev.ragasVersion || '-') + ' | Schema: ' + (campaign.ragas.schemaVersion || '')));
      const sp = campaign.ragas.sampling;
      if (sp) {
        ragasSection.appendChild(el('p', 'muted', 'Phạm vi mẫu Ragas (' + sp.mode + '): ' + sp.sampledCases + '/' + sp.totalCampaignCases + ' cases (' + sp.heldOutCount + ' held-out + ' + sp.behaviorCount + ' behavior; ' + sp.excludedCount + ' case ngoài mẫu chưa chấm Ragas).'));
      }
      const fmtSum = (s) => !s ? '-' : (s.mean !== null ? s.mean.toFixed(3) + ' (n=' + s.evaluatedCount + ', min=' + s.min.toFixed(3) + ', max=' + s.max.toFixed(3) + ')' : 'N/A (KAD=' + s.notApplicableCount + ', chưa chạy=' + s.notRunCount + ', lỗi=' + s.errorCount + ')');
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
        for (const h of ['Chiều phân rã', 'Khóa', 'Lượt (Đã chấm/KAD/Chưa/Lỗi)', 'Ctx Prec', 'Ctx Rec', 'Faith', 'Resp Rel', 'Fact Corr']) htr.appendChild(el('th', '', h));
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
  const fLang = document.getElementById('f-lang');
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
    detail.appendChild(el('h3', '', e.caseId + ' (Lần lặp ' + e.repetition + ') — ' + e.split + ' / ' + e.category + ' / ' + e.sizeBand));
    detail.appendChild(el('p', '', 'Độ trễ: ' + (e.latencyMs ?? '-') + ' ms | Chờ rate limit: ' + (e.rateLimitWaitMs ?? 0) + ' ms | Số lượt gọi/Input/Output token: ' + (e.turnUsage ? e.turnUsage.calls + '/' + e.turnUsage.inputTokens + '/' + e.turnUsage.outputTokens : '-')));
    if (e.errorDetail || (e.status === 'observed' && e.reasonCode !== 'ok' && e.reasonCode !== 'awaiting-clarification')) {
      detail.appendChild(el('div', 'err-box', 'Chi tiết chẩn đoán/lỗi (' + e.reasonCode + '): ' + (e.errorDetail || e.reasonCode)));
    }
    const qBlock = translateBlock(e.questions || []);
    appendToggleTextBlock(detail, keyOf(e) + '#q', 'Câu hỏi:', qBlock.orig, qBlock.vi, qBlock.hasVi);
    const fBlock = translateBlock(e.expectedFacts || []);
    appendToggleTextBlock(detail, keyOf(e) + '#facts', 'Đáp án chuẩn (Trạng thái kỳ vọng: ' + (e.expectedOutcomes || []).join(', ') + (e.clarificationPolicy ? '; làm rõ: ' + e.clarificationPolicy : '') + '):', fBlock.orig, fBlock.vi, fBlock.hasVi);
    if (Array.isArray(e.acceptableUncertainty) && e.acceptableUncertainty.length > 0) {
      const uBlock = translateBlock(e.acceptableUncertainty);
      appendToggleTextBlock(detail, keyOf(e) + '#unc', 'Giới hạn không chắc chắn chấp nhận được:', uBlock.orig, uBlock.vi, uBlock.hasVi);
    }

    const targets = targetsOf(e);
    if (targets.length === 0) {
      const aOrig = e.sanitizedAnswer || '[Không có câu trả lời / chưa chạy]';
      const aVi = translateLine(e.sanitizedAnswer) || aOrig;
      appendToggleTextBlock(detail, keyOf(e) + '#ans', 'Câu trả lời của hệ thống (' + e.reasonCode + '):', aOrig, aVi, aVi !== aOrig);
    }
    for (const t of targets) {
      const turnBox = el('div', 'card');
      turnBox.appendChild(el('strong', '', 'Lượt ' + t.turnIndex + ' (Kết quả: ' + (t.outcome || e.reasonCode) + ')'));
      if (t.question) {
        const tqVi = translateLine(t.question) || t.question;
        appendToggleTextBlock(turnBox, targetKey(e, t) + '#tq', 'Câu hỏi lượt ' + t.turnIndex + ':', t.question, tqVi, tqVi !== t.question);
      }
      const taOrig = t.sanitizedAnswer || '[Không có câu trả lời / chưa chạy]';
      const taVi = translateLine(t.sanitizedAnswer) || taOrig;
      appendToggleTextBlock(turnBox, targetKey(e, t) + '#ta', 'Câu trả lời của hệ thống:', taOrig, taVi, taVi !== taOrig);

      const supText = (t.suppliedContexts || []).map((s) => s.path + ':' + s.startLine + '-' + s.endLine + ' [' + s.evidenceId + ']\\n' + s.excerpt).join('\\n\\n');
      if (supText) {
        turnBox.appendChild(el('strong', '', 'Ngữ cảnh thực tế đã gửi cho Gemini (' + t.suppliedContexts.length + ' đoạn):'));
        turnBox.appendChild(el('pre', '', supText));
      }
      const snipText = (t.citedSnippets || []).map((s) => s.path + ':' + s.startLine + '-' + s.endLine + ' [' + s.evidenceId + ']\\n' + s.excerpt).join('\\n\\n');
      turnBox.appendChild(el('strong', '', 'Đoạn mã bằng chứng được trích dẫn:'));
      turnBox.appendChild(el('pre', '', snipText || '(không có)'));

      const rt = ragasByTurn.get(targetKey(e, t));
      if (rt) {
        turnBox.appendChild(el('strong', '', 'Điểm Ragas tham khảo (' + (statusVi[rt.status] || rt.status) + (rt.reason ? ': ' + rt.reason : '') + '):'));
        const rLines = ragasMetrics.map(([mk, label]) => {
          const cell = rt.metrics?.[mk];
          if (!cell) return label + ': -';
          const scoreStr = cell.score !== null && cell.score !== undefined ? cell.score.toFixed(4) : (statusVi[cell.status] || cell.status);
          return label + ': ' + scoreStr + (cell.reason ? ' — Lý do: ' + cell.reason : '');
        }).join('\\n');
        turnBox.appendChild(el('pre', '', rLines));
      }
      const adj = adjudications.get(targetKey(e, t));
      if (adj) {
        turnBox.appendChild(el('strong', '', 'Chấm thủ công của con người (Lượt ' + t.turnIndex + '):'));
        const sel = el('select');
        for (const v of ['pending-human', 'pass', 'fail']) {
          const o = el('option', '', dispVi[v] || v);
          o.value = v;
          if (adj.verdict === v) o.selected = true;
          sel.appendChild(o);
        }
        const ta = el('textarea');
        ta.rows = 3;
        ta.style.width = '100%';
        ta.placeholder = 'Nhập nhận xét một dòng (<= 1024 bytes) đối chiếu đáp án chuẩn...';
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
    detail.appendChild(el('strong', '', 'Các kiểm tra tự động (Deterministic Checks):'));
    const dims = e.grade?.dimensions || {};
    const dimSummary = Object.entries(dims).map(([k, v]) => k + ': ' + (dispVi[v.disposition] || v.disposition) + ' — mã: ' + v.reasonCode).join('\\n');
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
    let activeEntry = null;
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
      tdDisp.appendChild(el('span', 'badge b-' + disp, dispVi[disp] || disp));
      tr.appendChild(tdDisp);
      tr.appendChild(el('td', '', (e.latencyMs ?? '-') + ' ms'));
      tr.appendChild(el('td', '', (e.rateLimitWaitMs ?? 0) + ' ms'));
      tr.appendChild(el('td', '', e.turnUsage ? e.turnUsage.calls + ' (' + (e.turnUsage.inputTokens + e.turnUsage.outputTokens) + 't)' : '-'));
      const entryRagas = targetsOf(e).map((t) => ragasByTurn.get(targetKey(e, t))).filter(Boolean);
      const ragasLabel = entryRagas.length === 0 ? '-' : entryRagas.map((rt) => {
        if (rt.status !== 'evaluated') return 'L' + rt.turnIndex + ':' + (statusVi[rt.status] || rt.status);
        const vals = ragasMetrics.map(([mk]) => rt.metrics?.[mk]?.score).filter((v) => typeof v === 'number');
        const avg = vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(2) : '-';
        return 'L' + rt.turnIndex + ':' + avg;
      }).join(', ');
      tr.appendChild(el('td', '', ragasLabel));
      tr.addEventListener('click', () => { activeKey = keyOf(e); renderDetail(e); });
      tbody.appendChild(tr);
      if (activeKey === null || activeKey === keyOf(e)) { activeKey = keyOf(e); activeEntry = e; }
    }
    if (activeEntry) renderDetail(activeEntry);
  }

  for (const ctrl of [fSplit, fCat, fBand, fRep, fStatus, fSearch]) ctrl?.addEventListener('input', renderRows);
  fLang?.addEventListener('change', () => {
    langMode = fLang.value === 'orig' ? 'orig' : 'vi';
    fieldOverrides.clear();
    renderRows();
  });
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
