import { RAG_CHAT } from '../../../src/runtime/studio-rag-chat.ts';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { CONVERSATION_TRIAGE_ROUTES, createConversationTriageRoutes } from '../../../src/runtime/workspace-ui-activity-triage.ts';
import { CONVERSATION_TRIAGE_SCRIPT } from '../../../src/runtime/workspace-ui-conversation-triage.ts';
import { CONVERSATION_UI_STYLE } from '../../../src/runtime/workspace-ui-conversation-style.ts';
import { createWorkspaceActivityRegistry } from '../../../src/runtime/workspace-ui-activity.ts';

// Controlled sibling shell mounts the production triage hook. The actual shared shell is wired by its owner.
function page(loss: string): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>${CONVERSATION_UI_STYLE}</style></head><body>
  <aside class="conv-sidebar"><strong>slop-loop</strong><nav class="conv-nav"><button id="test-triage">Triage issue</button><button id="test-other">Controlled sibling</button><button id="test-fresh">Fresh triage</button></nav><p>Controlled owner data</p></aside>
  <aside hidden id="rag-panel"></aside><main class="conv-main"><header class="conv-topbar">Conversational Studio <span id="status" role="status"></span></header><section id="conv-thread" class="conv-thread" aria-live="polite"></section><div class="conv-composer-wrap"><form id="conv-composer-form" class="conv-composer"><div id="conv-slice-fields" class="conv-fields"></div><div class="conv-composer-row"><textarea id="conv-prompt-input"></textarea><button id="conv-submit-btn">Send</button></div></form></div></main>
  <script>(function(){
  ${RAG_CHAT}
  var sliceHandlers={};var state={workflow:'triage',activities:{},pendingSubmit:false,streamBroken:false,error:null};var routes=${JSON.stringify(CONVERSATION_TRIAGE_ROUTES)};
  window.testEffects=0;window.testReads=0;window.testTerminals=0;
  function h(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=String(text);return e;}
  function clearEl(e){e.replaceChildren();}function byId(id){return document.getElementById(id);}
  async function apiCall(name,params,body){var route=routes[name];var path=route.path.replace(/:id/g,encodeURIComponent(params&&params.id||''));if(route.method==='POST')window.testEffects++;else window.testReads++;
    var refuse=${JSON.stringify(loss === 'refused-answer')}&&name==='conversationTriageAnswers'&&!window.answerRefused;if(refuse)window.answerRefused=true;
    var res=await fetch(path,{method:route.method,headers:{'x-operator-token':refuse?'wrong':'operator','content-type':'application/json'},body:body?JSON.stringify(body):undefined});var data=await res.json();
    if(${JSON.stringify(loss.startsWith('delayed-') || loss.startsWith('terminal-'))}&&name===${JSON.stringify(loss === 'delayed-context' ? 'conversationTriage' : 'conversationTriageAnswers')}&&!window.receiptDelayed){window.receiptDelayed=true;await new Promise(resolve=>{window.releaseReceipt=resolve;});if(${JSON.stringify(loss === 'delayed-error')})throw Error('Delayed lost receipt');}
    if(${JSON.stringify(loss === 'delayed-read' || loss.startsWith('terminal-') || loss === 'inspection-submit')}&&name==='conversationTriageSession'&&!window.readDelayed){window.readDelayed=true;await new Promise(resolve=>{window.releaseRead=resolve;});}
    if(${JSON.stringify(loss === 'terminal-failure')}&&name==='conversationTriageOperation'&&window.readDelayed&&!window.resultReadFailed){window.resultReadFailed=true;throw Error('Result unavailable');}
    if(!res.ok){var error=Error('Request refused');error.status=res.status;error.code=data.error;throw error;}if(!window.receiptLost&&name===${JSON.stringify(loss.startsWith('lost-answer') ? 'conversationTriageAnswers' : loss === 'lost-start' ? 'conversationTriage' : '')}){window.receiptLost=true;throw Error('Lost receipt');}if(route.method==='POST')window.testReceipts=(window.testReceipts||0)+1;return data.result;}
  function renderActivityDetails(host,id){var rec=state.activities[id];if(!rec)return;var details=h('details','conv-activity');details.open=!rec.terminal;details.appendChild(h('summary',null,'Observed activity'));rec.events.forEach(function(e){details.appendChild(h('p',null,e.summary));});host.appendChild(details);}
  function renderAll(){var thread=byId('conv-thread');clearEl(thread);if(state.error)thread.appendChild(h('p','bad-text',state.error));if(state.workflow==='triage')sliceHandlers.triage.render(thread,ctx);else thread.appendChild(h('p',null,'Controlled sibling view'));}
  function connectActivityStream(id,handlers){var rec=state.activities[id]||(state.activities[id]={events:[],terminal:false});(async function(){try{var res=await fetch('/api/activity/'+id,{headers:{'x-operator-token':'operator'}});var reader=res.body.getReader();var buffer='';var decoder=new TextDecoder();for(;;){var chunk=await reader.read();if(chunk.done)return;buffer+=decoder.decode(chunk.value,{stream:true});var blocks=buffer.split('\\n\\n');buffer=blocks.pop();blocks.forEach(function(block){var line=block.split('\\n').find(function(l){return l.startsWith('data: ');});if(!line)return;var ev=JSON.parse(line.slice(6));if(rec.events.some(function(e){return e.sequence===ev.sequence;}))return;rec.events.push(ev);if(['waiting','completed','failed'].includes(ev.kind)){rec.terminal=true;window.testTerminals++;}handlers.onEvent(ev);renderAll();});}}catch(_){handlers.onFailure();renderAll();}})();}
  var ctx={state:state,h:h,clearEl:clearEl,byId:byId,apiCall:apiCall,connectActivityStream:connectActivityStream,renderActivityDetails:renderActivityDetails,renderAll:renderAll,setStatus:function(text){byId('status').textContent=text;}};
  ${CONVERSATION_TRIAGE_SCRIPT}
  byId('conv-composer-form').onsubmit=function(ev){ev.preventDefault();if(state.workflow==='triage')void sliceHandlers.triage.submit(ctx);};
  byId('test-other').onclick=function(){state.workflow='other';renderAll();};byId('test-triage').onclick=function(){state.workflow='triage';byId('conv-slice-fields').removeAttribute('data-triage-mode');renderAll();};renderAll();
  byId('test-fresh').onclick=function(){state.triage=null;state.pendingSubmit=false;state.error=null;ctx.setStatus('Fresh thread');byId('conv-slice-fields').removeAttribute('data-triage-mode');renderAll();};
  })();</script></body></html>`;
}

for (const width of [1280, 390])
  for (const loss of [
    'normal',
    'lost-answer',
    'lost-answer-held',
    'lost-start',
    'refused-answer',
    'delayed-read',
    'delayed-success',
    'delayed-error',
    'delayed-context',
    'terminal-inspection',
    'terminal-failure',
    'terminal-context',
    'inspection-submit',
  ])
    test(`a reporter clarifies a task and inspects its recommendation in Chrome at ${width}px with ${loss}`, async () => {
      let release!: () => void;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      let releaseAnswer!: () => void;
      const heldAnswer = new Promise<void>(resolve => {
        releaseAnswer = resolve;
      });
      let answerHeld = false;
      let version = 0;
      let posts = 0;
      let forbidden = 0;
      const dimension = { known: true, summary: 'Booking overlap reported', evidenceIds: ['repo-proof'] };
      const value = () => ({
        triageId: 'triage-browser',
        version,
        status: version < 3 ? 'needs-info' : 'assessed',
        rawPayload: 'SECRET_SENTINEL_PROVIDER',
        outcome: {
          status: version < 3 ? 'needs-info' : 'assessed',
          assessment: {
            repositoryId: 'booking',
            repositorySnapshotDigest: 'a'.repeat(64),
            provenance: 'mock',
            classification: { value: 'defect', assertionIds: ['a1'] },
            destination: { value: version < 3 ? 'undetermined' : 'uc03-repair', assertionIds: ['a1'] },
            severity: { value: version < 3 ? 'undetermined' : 'P1', functionality: dimension, affectedUsers: dimension, workaround: dimension },
            assertions: [{ id: 'a1', text: 'Overlap defect <img src=x onerror=alert(1)>', basis: 'inference', evidenceIds: ['repo-proof'] }],
            evidenceIds: ['repo-proof'],
            uncertainties: [],
            questions:
              version < 3
                ? [{ id: version === 1 ? 'q-scope' : 'q-workaround', text: version === 1 ? 'Does this affect every booking?' : 'Is a workaround available?', reason: 'Needed for impact' }]
                : [],
          },
        },
        citations: [
          {
            id: 'repo-proof',
            kind: 'repository',
            repository: { repositoryId: 'booking', snapshotDigest: 'a'.repeat(64), fileDigest: 'b'.repeat(64), path: 'src/booking.py', startLine: 1, endLine: 2 },
          },
        ],
      });
      const owner = createServer(async (req, res) => {
        if (!req.url?.startsWith('/api/uc01/triage')) {
          forbidden++;
          res.writeHead(404);
          res.end();
          return;
        }
        if (req.method === 'POST') {
          posts++;
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          if (posts > 1) {
            const body = JSON.parse(Buffer.concat(chunks).toString()) as { expectedVersion: number; questionId: string };
            assert.equal(body.expectedVersion, version);
            assert.equal(body.questionId, version === 1 ? 'q-scope' : 'q-workaround');
          }
          if (posts === 1) await held;
          if ((posts === 2 && (['lost-answer-held', 'delayed-read'].includes(loss) || loss.startsWith('terminal-'))) || (posts === 3 && ['delayed-success', 'delayed-error'].includes(loss))) {
            answerHeld = true;
            await heldAnswer;
            answerHeld = false;
          }
          version++;
        }
        res.end(JSON.stringify({ ok: true, result: value() }));
      });
      await new Promise<void>(resolve => owner.listen(0, '127.0.0.1', resolve));
      const oa = owner.address();
      assert(oa && typeof oa !== 'string');
      const activity = createWorkspaceActivityRegistry();
      const route = createConversationTriageRoutes({ activity, operatorToken: 'operator', getUc01TargetUrl: () => `http://127.0.0.1:${oa.port}` });
      const server = createServer(async (req, res) => {
        if (req.url === '/') {
          res.setHeader('content-type', 'text/html; charset=utf-8');
          res.end(page(loss));
        } else if (req.url === '/test/release') {
          release();
          res.end('{}');
        } else if (req.url === '/test/release-answer') {
          releaseAnswer();
          res.end('{}');
        } else if (req.url === '/test/owner') {
          res.end(JSON.stringify({ version, posts, answerHeld }));
        } else if (req.url?.startsWith('/api/activity/')) activity.stream(req, res, req.url.slice('/api/activity/'.length), 'operator');
        else if (!(await route(req, res, req.url ?? '/', 'operator'))) {
          res.writeHead(404);
          res.end();
        }
      });
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
      const sa = server.address();
      assert(sa && typeof sa !== 'string');
      const evidence = resolve(process.env['TRIAGE_BROWSER_EVIDENCE_ROOT'] ?? '.agent-work/2026-12-15/studio014-t03/browser-runs', `${Date.now()}-${process.pid}`);
      mkdirSync(evidence, { recursive: true });
      const emitted = import.meta.url.includes('/dist/');
      const report = resolve(evidence, `browser-${loss}-${emitted ? 'emitted' : 'source'}-${width}.json`);
      try {
        const result = await promisify(execFile)(process.execPath, [resolve('tests/runtime/support/conversation-triage-browser.mjs'), `http://127.0.0.1:${sa.port}`, String(width), report, loss], {
          timeout: 45000,
          windowsHide: true,
        });
        assert.match(result.stdout, /"passed":/u);
        assert.equal(posts, ['lost-start', 'delayed-context'].includes(loss) ? 1 : loss === 'terminal-context' ? 2 : 3);
        assert.equal(forbidden, 0);
        const observed = JSON.parse(readFileSync(report, 'utf8')) as { metrics: { width: number } };
        assert.equal(observed.metrics.width, width);
      } finally {
        release();
        releaseAnswer();
        activity.closeAll();
        server.closeAllConnections();
        owner.closeAllConnections();
        await Promise.all([new Promise<void>(resolve => server.close(() => resolve())), new Promise<void>(resolve => owner.close(() => resolve()))]);
      }
    });

test('triage renders English fields, hides fixed repo ID in details, separates outcome cards, and guards missing code links', async () => {
  const { runInNewContext } = await import('node:vm');
  class Node {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    value = '';
    placeholder = '';
    required = false;
    readOnly = false;
    disabled = false;
    htmlFor = '';
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: Node[] = [];
    listeners = new Map<string, (() => void)[]>();
    oninput: (() => void) | null = null;
    constructor(tag: string) {
      this.tagName = tag.toLowerCase();
    }
    classList = {
      add: (c: string) => {
        if (!this.className.split(/\s+/u).includes(c)) this.className = `${this.className} ${c}`.trim();
      },
      remove: (c: string) => {
        this.className = this.className
          .split(/\s+/u)
          .filter(x => x && x !== c)
          .join(' ');
      },
    };
    appendChild(child: Node): Node {
      this.children.push(child);
      return child;
    }
    replaceChildren(): void {
      this.children.length = 0;
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }
    addEventListener(k: string, fn: () => void): void {
      this.listeners.set(k, [...(this.listeners.get(k) ?? []), fn]);
    }
    focus(): void {
      /* noop */
    }
    querySelectorAll(sel: string): Node[] {
      const out: Node[] = [];
      const wanted = sel.split(',').map(s => s.trim());
      const walk = (n: Node) => {
        for (const c of n.children) {
          if (wanted.includes(c.tagName)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    findById(id: string): Node | null {
      if (this.id === id) return this;
      for (const c of this.children) {
        const hit = c.findById(id);
        if (hit) return hit;
      }
      return null;
    }
    allText(): string {
      return this.textContent + this.children.map(c => c.allText()).join(' ');
    }
  }
  const fields = new Node('div');
  const thread = new Node('section');
  const prompt = new Node('textarea');
  prompt.id = 'conv-prompt-input';
  const submitBtn = new Node('button');
  submitBtn.id = 'conv-submit-btn';
  const byId = (id: string) => (id === 'conv-slice-fields' ? fields : id === 'conv-prompt-input' ? prompt : id === 'conv-submit-btn' ? submitBtn : fields.findById(id));
  const state = { workflow: 'triage', activities: {}, pendingSubmit: false, streamBroken: false, error: null as string | null, triage: null as unknown };
  const ctx = {
    state,
    byId,
    clearEl: (n: Node) => n.replaceChildren(),
    h: (tag: string, cls: string | null, txt?: string) => {
      const n = new Node(tag);
      if (cls) n.className = cls;
      if (txt !== undefined) n.textContent = txt;
      return n;
    },
    apiCall: async () => {
      const err = Object.assign(new Error('Refused'), { status: 400 });
      throw err;
    },
    connectActivityStream: () => undefined,
    renderActivityDetails: () => undefined,
    renderAll: () => undefined,
    setStatus: () => undefined,
  };
  const body = {
    getAttribute: (name: string) => (name === 'data-repository-name' ? 'Booking Service' : null),
  };
  const res = runInNewContext(
    `var sliceHandlers = {};
     var h=ctx.h;
     ${RAG_CHAT}
     ${CONVERSATION_TRIAGE_SCRIPT}
     sliceHandlers.triage.configureRepository('booking-internal');
     sliceHandlers.triage.render(thread, ctx);
     var initialTitle = byId('triage-title').placeholder;
     var fixedText = fields.allText();
     var repoDet = fields.querySelectorAll('details')[0];
     var hasIntro = thread.allText().includes('What issue are you facing?');
     // Draft preserved on missing fields
     state.triage.draft = 'Keep draft';
     prompt.value = '';
     sliceHandlers.triage.submit(ctx);
     var missingErr = state.error;
     // Separated cards + missing repo citation guard
     state.triage.entries.push({
       text: 'Bug report',
       result: {
         triageId: 't1',
         status: 'assessed',
         classification: { value: 'defect' },
         destination: { value: 'uc03-repair', rationale: ['Matches bug'] },
         severity: { value: 'P2', functionality: { known: true, summary: 'Partial' }, affectedUsers: { known: false, summary: 'Unknown' }, workaround: { known: true, summary: 'Retry' } },
         assertions: [{ basis: 'observation', text: '**Fails on edge', evidenceIds: [] },{basis: 'inference',text: String.fromCharCode(96)+'unfinished',evidenceIds: [] }],
         uncertainties: ['Needs trace'],
         questions: [],
         citations: [{ id: 'rep-1', kind: 'reporter' }, { id: 'bad-repo', kind: 'repository', repository: { path: '', startLine: 1, endLine: 2 } }],
       },
     });
     thread.replaceChildren();
     sliceHandlers.triage.render(thread, ctx);
     ({
       initialTitle,
       fixedText,
       hasRepoDet: Boolean(repoDet),
       repoReadOnly: byId('triage-repository').readOnly,
       hasIntro,
       submitLabel: submitBtn.textContent,
       missingErr,
       draftKept: state.triage.draft,
       threadText: thread.allText(),
       artifactDetails: thread.querySelectorAll('details').filter(node=>node.className==='conv-artifact').length,
       workflowAfter: state.workflow,
     })`,
    {
      thread,
      ctx,
      fields,
      prompt,
      submitBtn,
      byId,
      state,
      document: { body, activeElement: null, querySelector: () => null },
      crypto: { randomUUID: () => 'u1' },
    },
  ) as Record<string, unknown>;

  assert.equal(res['hasIntro'], true, 'Start with the guided issue form');
  assert.match(String(res['fixedText']), /Project: Booking Service/u);
  assert.equal(res['hasRepoDet'], true, 'Fixed repository ID must live inside details');
  assert.equal(res['repoReadOnly'], true);
  assert.equal(res['submitLabel'], 'Analyze issue');
  assert.match(String(res['initialTitle']), /Example:/u);
  assert.match(String(res['missingErr']), /Repository, title and issue description/u);
  assert.equal(res['draftKept'], 'Keep draft');
  assert.match(String(res['threadText']), /Assessment recommendation/u);
  assert.match(String(res['threadText']), /Severity and impact/u);
  assert.ok(String(res['threadText']).includes('**Fails on edge'));
  assert.ok(String(res['threadText']).includes('`unfinished'));
  assert.match(String(res['threadText']), /No evidence attached/u);
  assert.match(String(res['threadText']), /Recommended next step/u);
  assert.doesNotMatch(String(res['threadText']), /Select the next workflow to proceed|Copy recommendation/u);
  assert.match(String(res['threadText']), /⧉/u);
  assert.equal(res['artifactDetails'], 0, 'Invalid/non-repository citations must not expose openable code excerpts');
  assert.equal(res['workflowAfter'], 'triage', 'Triage must never auto-switch to repair');
});
