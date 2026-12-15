/**
 * Triage Issue (UC-01) rendering & action fragment for Coding Agent Studio.
 * Runs inside the single IIFE wrapper in workspace-ui-html.ts.
 */

export const WORKSPACE_UI_TRIAGE_SCRIPT = String.raw`
  function triageIssue(issueText) {
    var text = (issueText || "").trim();
    if (!text || state.uc01Loading) return;
    var active = activeRepoName();
    var targetRepo = typeof triageTarget !== "undefined" && triageTarget ? triageTarget.id : state.repositoryIds.indexOf(active) !== -1 ? active : state.repositoryIds[0];
    var payload = {
      idempotencyKey: "ui-triage-" + crypto.randomUUID(),
      issue: { title: text.split("\n")[0].slice(0, 120), body: text },
    };
    if (targetRepo) payload.repositoryId = targetRepo;
    return updateTriage(null, text, payload);
  }

  async function updateTriage(previous, text, payload) {
    if (state.uc01Loading) return;
    var reqSeq = ++state.uc01Seq;
    state.selectedUcHistory = null;
    state.activeUcHistId = null;
    state.error = null;
    state.previewMsg = null;
    state.uc01Loading = true;
    state.uc01Result = previous;
    state.uc01LastIssue = text;
    renderAll();
    try {
      var route = previous ? (payload ? "triageAnswers" : "triageSession") : "triage";
      var res = await routeApi(route, previous ? { id: previous.triageId } : {}, payload);
      if (reqSeq !== state.uc01Seq) return;
      state.uc01Result = res;
      recordUcHistory("triage", text.split("\n")[0], res);
      setStatus(triageLabel(res.status), res.status === "assessed" ? "ok" : res.status === "needs-info" ? "warn" : "err");
    } catch (err) {
      if (reqSeq !== state.uc01Seq) return;
      var explanation = triageNotice(err.code) || formatFriendlyError(err);
      state.error = explanation + (err.code ? " (" + err.code + ")" : "");
      if (err.code === "UPSTREAM_UNCONFIGURED") {
        state.hostMode = "standalone";
        setStatus("Local", "");
      } else if (isAuthFailure(err)) {
        state.tokenOpen = true;
        setStatus("Auth Required", "err");
      } else {
        setStatus("Error", "err");
      }
    } finally {
      if (reqSeq === state.uc01Seq) {
        state.uc01Loading = false;
        renderAll();
      }
    }
  }

  function triageLabel(value) {
    var labels = {
      defect: "Software defect", feature: "Feature request", ambiguous: "Unclear issue",
      irrelevant: "Out of scope", malicious: "Malicious input", undetermined: "Undetermined",
      "uc03-repair": "UC-03 code repair", "backlog-feature": "Feature backlog",
      assessed: "Assessed", "needs-info": "Needs information", "invalid-input": "Invalid report",
      denied: "Access denied", "pending-approval": "Approval required", conflict: "Session conflict",
      exhausted: "Budget exhausted", timeout: "Assessment timed out", uncertain: "Outcome uncertain",
      error: "Assessment failed", reporter: "Issue report", answer: "Follow-up answer", repository: "Source code",
      fact: "Fact", inference: "Inference", unknown: "Unknown"
    };
    return Object.hasOwn(labels, value) ? labels[value] : String(value || "Not available");
  }

  function triageNotice(code) {
    var key = String(code || "").toLowerCase().replaceAll("_", "-");
    if (/uncertain|pending-retry/.test(key)) return "The outcome is uncertain. Check the saved session before retrying.";
    if (/budget|exhaust|limit/.test(key)) return "The assessment reached a resource limit.";
    if (/time.?out/.test(key)) return "The assessment timed out.";
    if (/evidence|citation|snapshot/.test(key)) return "Repository evidence could not be verified.";
    if (/provider|model|gemini/.test(key)) return "The model provider could not complete the assessment.";
    if (/stale|conflict|version/.test(key)) return "The session has changed. Reload it before answering.";
    return "";
  }

  function renderUc01Section(hero) {
    var hist = state.selectedUcHistory && state.selectedUcHistory.workflow === "triage" ? state.selectedUcHistory : null;
    if (state.workflow !== "triage" || (!hist && !state.uc01Loading && !state.uc01Result)) return;
    var issueText = hist ? hist.title : state.uc01LastIssue;
    var card = el("article", "msg triage");
    hero.appendChild(card);
    var header = el("header", "triage-head");
    var heading = el("div");
    heading.appendChild(el("h2", null, "Issue Triage Assessment"));
    if (typeof triageTarget !== "undefined" && triageTarget) heading.appendChild(el("div", "triage-repo mono", triageTarget.name));
    header.appendChild(heading);
    card.appendChild(header);
    if (!hist && state.uc01Loading) {
      header.appendChild(el("span", "pill info", "Assessing…"));
      card.appendChild(el("p", null, "Checking the report and repository evidence…"));
      return;
    }
    var res = (hist ? hist.data : state.uc01Result) || {};
    var outcome = res.outcome || {};
    var assessment = outcome.assessment || res.assessment || {};
    var statusVal = res.status || outcome.status || "unknown";
    var pending = statusVal === "needs-info";
    var done = statusVal === "assessed";
    header.appendChild(el("span", "pill " + (done ? "ok" : pending ? "warn" : "err"), triageLabel(statusVal)));

    function section(title, extra) {
      var block = el("section", "triage-section " + (extra || ""));
      block.appendChild(el("h3", null, title));
      card.appendChild(block);
      return block;
    }

    var classification = assessment.classification?.value || res.decision || res.recommendation;
    var severity = assessment.severity;
    var destination = assessment.destination;
    if (done || pending || classification || severity || destination) {
      var grid = el("div", "triage-grid");
      [["Classification", classification], ["Severity", severity?.value], ["Suggested route", destination?.value]].forEach(function(pair) {
        var cell = el("div", "triage-stat");
        cell.appendChild(el("div", "triage-key", pair[0]));
        cell.appendChild(el("strong", null, triageLabel(pair[1])));
        grid.appendChild(cell);
      });
      card.appendChild(grid);
    }
    var labels = res.labels || res.recommendedLabels || res.suggestedLabels;
    if (Array.isArray(labels)) labels.forEach(function(label){ card.appendChild(el("span","pill info",label)); });
    var summary = res.summary || res.rationale || res.reason;
    if (issueText || summary) {
      var overview = section(hist ? "Saved issue" : "Issue overview");
      if (issueText) overview.appendChild(el("p", null, issueText));
      if (summary && summary !== issueText) overview.appendChild(el("p", null, summary));
    }
    var notice = outcome.safeMessage || triageNotice(outcome.reasonCode || res.reasonCode || statusVal);
    if (notice || outcome.nextAction) {
      var note = section(done ? "Assessment summary" : "Assessment notice", "triage-notice");
      if (notice) note.appendChild(el("p", null, notice));
      if (outcome.nextAction) note.appendChild(el("p", null, outcome.nextAction));
    }
    function list(value) { return Array.isArray(value) ? value.filter(Boolean) : []; }
    var citations = list(res.citations).filter(function(entry){return typeof entry.id === "string";});
    var sources = new Map();
    citations.forEach(function(entry,i){ sources.set(entry.id, {number:i+1}); });
    function refs(parent, ids) {
      list(ids).forEach(function(id) {
        var source = sources.get(id);
        if (!source) { parent.appendChild(el("span","mono", " " + id)); return; }
        var link = el("button", "triage-ref", "[" + source.number + "]");
        link.type = "button";
        link.title = "Show evidence " + source.number;
        link.onclick = function() {
          source.row.focus();
          source.row.scrollIntoView({block:"center"});
        };
        parent.appendChild(link);
      });
    }
    var missing = list([assessment.questions, res.missingInfo, res.questions].find(Array.isArray));
    var reloadable = res.triageId && Number.isInteger(res.version);
    if (pending || missing.length) {
      var questions = section("Information needed", "triage-notice");
      missing.forEach(function(q) {
        var group = el("div","triage-item");
        group.appendChild(el("strong", null, q.text || q.prompt || String(q)));
        if (q.reason) group.appendChild(el("p",null,q.reason));
        questions.appendChild(group);
        if (!pending || !reloadable || !q.id) return;
        var input = el("textarea","field-input");
        input.placeholder = "Your answer";
        input.setAttribute("aria-label",q.text || "Your answer");
        group.appendChild(input);
        var submit = el("button","btn primary sm","Submit answer");
        submit.type = "button";
        submit.onclick = function(){
          var text = input.value.trim();
          if (text) updateTriage(res,issueText,{idempotencyKey:"ui-answer-"+crypto.randomUUID(),expectedVersion:res.version,questionId:q.id,answers:[text]});
        };
        group.appendChild(submit);
      });
    }
    if (severity) {
      var impact = section("Impact assessment");
      [["functionality","Affected functionality"],["affectedUsers","Affected users"],["workaround","Workaround"]].forEach(function(pair) {
        var dimension = severity[pair[0]];
        var row = el("div","triage-impact");
        row.appendChild(el("strong",null,pair[1]));
        var detail = el("div");
        if (!dimension?.known) detail.appendChild(el("span","pill warn","Insufficient information"));
        var line = el("p",null,dimension?.summary);
        refs(line,dimension?.evidenceIds);
        detail.appendChild(line);
        row.appendChild(detail);
        impact.appendChild(row);
      });
    }
    var assertions = list(assessment.assertions);
    function finding(parent,a){
      var item = el("div","triage-item");
      var tone = a.basis === "fact" ? "ok" : a.basis === "inference" ? "info" : "warn";
      item.appendChild(el("span","pill "+tone,triageLabel(a.basis)));
      var text = el("p",null,a.text);
      refs(text,a.evidenceIds);
      item.appendChild(text);
      parent.appendChild(item);
    }
    if (assertions.length) {
      var findings = section("Findings & reasoning");
      assertions.forEach(function(a){ finding(findings,a); });
    }
    if (citations.length) {
      var evidence = section("Evidence · " + citations.length);
      citations.forEach(function(entry,index){
        var row = el("div","triage-source");
        row.tabIndex = -1;
        sources.get(entry.id).row = row;
        row.appendChild(el("strong",null,"["+(index+1)+"]  "+triageLabel(entry.kind)));
        var location = entry.repository;
        if (location) {
          var ref = location.path + ":" + location.startLine + "-" + location.endLine;
          appendTriageCitation(row,entry,ref);
          if (navigator.clipboard?.writeText) {
            var copy = el("button","hist-act","Copy reference");
            copy.type = "button";
            copy.onclick = function(){
              navigator.clipboard.writeText(ref).then(function(){copy.textContent="Copied";},function(){copy.textContent="Copy failed";});
            };
            row.appendChild(copy);
          }
        } else if (entry.questionId) row.appendChild(el("span","mono"," · "+entry.questionId));
        evidence.appendChild(row);
      });
    }
    if (destination) {
      var route = section("Recommended next step");
      route.appendChild(el("strong",null,triageLabel(destination.value)));
      route.appendChild(el("p","triage-muted","Recommendation only. No action has been taken."));
      assertions.filter(function(a){return list(destination.assertionIds).includes(a.id);}).forEach(function(a){finding(route,a);});
    }
    if (Array.isArray(assessment.uncertainties) && assessment.uncertainties.length) {
      var unknowns = section("Remaining uncertainties");
      assessment.uncertainties.forEach(function(item){unknowns.appendChild(el("p",null,item));});
    }
    var footer = el("footer","triage-section");
    if (reloadable) {
      var refresh = el("button","btn sm","Reload session");
      refresh.type = "button";
      refresh.onclick = function(){updateTriage(res,issueText);};
      footer.appendChild(refresh);
    }
    var technical = el("details","usage-details");
    technical.appendChild(el("summary",null,"Technical details"));
    if (res.triageId || res.id) technical.appendChild(el("p","mono","Triage ID: "+(res.triageId || res.id)));
    if (res.clarity || res.clarityScore !== undefined) technical.appendChild(el("p",null,"Clarity: "+(res.clarity ?? res.clarityScore)));
    renderRawJsonToggle(technical,"Raw Triage JSON",res);
    footer.appendChild(technical);
    card.appendChild(footer);
  }


  function hasActiveUcResult() {
    var hasHist = Boolean(state.selectedUcHistory && state.selectedUcHistory.workflow === state.workflow);
    return (
      hasHist ||
      (state.workflow === "review" && (state.reviewLoading || Boolean(state.reviewResult))) ||
      (state.workflow === "triage" && (state.uc01Loading || Boolean(state.uc01Result))) ||
      (state.workflow === "rag" && (state.uc02Loading || Boolean(state.uc02Result) || Boolean(state.uc02PendingOpId))) ||
      (state.workflow === "recovery" && Boolean(state.uc04Status))
    );
  }
`;
