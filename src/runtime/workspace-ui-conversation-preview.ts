import { completionClause, verificationClause } from './workspace-ui-preview.ts';
import { phrases } from '../foundation/specialist-preview.ts';

export const CONVERSATION_PREVIEW = String.raw`
  var publicPhrases = ${JSON.stringify(phrases)};
  function clearDraft(rec) {
    if (!rec?.draft) return;
    rec.draft.card.remove();
    rec.draft = null;
  }

  function receivePreview(rec, obj, id, nonce) {
    if (!obj || obj.activityId!==id || obj.nonce!==nonce || state.workflow!=="repair" ||
        rec.partial || rec.terminal || rec.interrupted || rec.reconnecting || obj.cursor!==rec.lastSeq ||
        obj.experimentId!==rec.experimentId || (state.repair.experimentId && state.repair.experimentId!==obj.experimentId)) return;
    var {role, text, runId, assignment, turn, revision, eventId}=obj;
    var answer=obj.kind==="answer";
    if(answer){
      if(role!=="assistant" || assignment!==0 || turn!==0 || !Number.isSafeInteger(revision) || revision<1 ||
         eventId!==rec.experimentId+":outcome:completed" ||
         !${JSON.stringify([completionClause, completionClause + ' ' + verificationClause])}.includes(text)) return;
    } else {
      if(rec.answerStarted || obj.kind!=="specialist" || !Object.hasOwn(publicPhrases,role) || typeof runId!=="string" || !runId ||
         eventId!==runId+":preview:"+assignment+":"+turn+":"+role ||
         ![assignment,turn,revision].every(function(n){return Number.isSafeInteger(n)&&n>0;}) ||
         typeof text!=="string" || text.length>480) return;
      if (text) {
        var parts=text.split(". "),partial=parts.pop(),allowed=publicPhrases[role];
        if(!parts.every(function(s){return allowed.includes(s+".");}) ||
           !allowed.some(function(s){return s.startsWith(partial);})) return;
      }
      var assigned=rec.events.findLast(function(ev){return ev.stage==="confirmed_transition" && ["assignment_start","handoff"].includes(ev.details?.transition);});
      if(!assigned || !assigned.details?.eventId?.endsWith(":assign:"+assignment+":"+role) ||
         (assigned.details.transition==="handoff" && assigned.details.runId!==runId) ||
         turn<(rec.previewTurn||0)) return;
    }
    if(rec.previewRun && rec.previewRun!==runId)return;
    if(answer)rec.answerStarted=true;
    var draft=rec.draft;
    if (turn===rec.previewTurn) {
      if (!draft || draft.eventId!==eventId || revision<=draft.revision) return;
    } else {
      clearDraft(rec);
      rec.previewTurn=turn;
      rec.previewRun=runId;
      if (!text) return;
      var card=h("div","conv-commentary");
      card.dataset.role=role;
      card.dataset.provisional="true";
      card.setAttribute("aria-live","off");
      card.appendChild(h("strong",null,ALLOWED_SPEAKER_ROLES[role]+" - Draft"));
      card.appendChild(h("p","conv-commentary-text"));
      draft=rec.draft={eventId,card,role,turn};
    }
    if (!text) {clearDraft(rec);return;}
    draft.revision=revision;
    draft.card.lastChild.textContent=text;
    if(!draft.card.isConnected) renderAll();
  }

  function settleDraft(rec,ev) {
    var draft=rec.draft;
    var answer=ev.stage==="confirmed_transition" && ev.details?.role==="assistant" && ev.details.confirmedOutcome===true &&
      ev.details.eventId===rec.experimentId+":outcome:completed";
    if (draft && (answer ? draft.eventId===ev.details.eventId :
        ev.stage==="commentary" && draft.role===ev.details?.role && draft.turn===ev.details.turn && rec.previewRun===ev.details.runId)) {
      ev.card=draft.card;
      rec.draft=null;
    } else clearDraft(rec);
    if((!answer && ev.stage!=="commentary") || (rec.replay && !draft) || !ev.details?.eventId) return;
    var live=byId("specialist-announcements");
    if (!live) {
      live=h("div");
      live.id="specialist-announcements";
      live.setAttribute("aria-live","polite");
      live.style.cssText="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)";
      document.body.appendChild(live);
    }
    var note=h("span",null,ALLOWED_SPEAKER_ROLES[ev.details.role]+": "+ev.summary);
    note.dataset.announcement=ev.details.eventId;
    live.appendChild(note);
  }
`;
