import { ACTIVITY_UI } from './task-activity-ui.ts';
import { INVESTIGATION_UI } from './task-investigation-ui.ts';
import { PUBLICATION_UI } from './task-publication-ui.ts';
import { DELIVERY_UI } from './task-delivery-ui.ts';
import { START_UI } from './task-start-ui.ts';
import { threadLocalUi } from './thread-local-ui.ts';

// Local repair is a separate, explicit action. Ordinary Send keeps the existing question and issue routes.
export const threadLocal = String.raw`
${threadLocalUi}
${INVESTIGATION_UI}
${ACTIVITY_UI}
${START_UI}
${DELIVERY_UI}
${PUBLICATION_UI}
const addLocal = el('button');
$('project').after(addLocal);
const localPanel = el('section');
localPanel.id = 'local-project';
$('compose').before(localPanel);
let localController, offerAutoStart;

function clearLocal() {
  offerAutoStart=null;
  localController?.abort();
  localPanel.replaceChildren();
  localPanel.inert = false;
  addLocal.disabled = false;
}
function localLabels() {
  addLocal.textContent = tr('Add local project', 'Thêm dự án cục bộ');
}
function chooseProject() {
  clearLocal();
  project = targets[$('project').selectedIndex] || null;
  clearThreads();
  if (project?.selection?.startsWith('local.')) {
    localController = new AbortController();
    localProject(project, localController.signal);
  }
}
function showTargets(list, index) {
  targets = list;
  const menu = $('project');
  menu.replaceChildren(...list.map((p, i) => new Option(p.name, String(i))));
  menu.disabled = !list.length;
  menu.selectedIndex = index;
  chooseProject();
}
$('project').onchange = chooseProject;
addLocal.onclick = async () => {
  const generation = identity;
  if (!connected || addLocal.disabled) return;
  localPanel.inert = true;
  addLocal.disabled = $('project').disabled = true;
  $('notice').textContent = '';
  try {
    const picked = await request('conversations/projects', {});
    if (!picked || generation !== identity) return;
    if (!picked.selection || picked.projects[picked.index]?.selection !== picked.selection) throw Error();
    const registered = targets.filter(p => !p.selection?.startsWith('local.'));
    showTargets([...picked.projects, ...registered], picked.index);
  } catch {
    if (generation === identity) {
      if (small.matches) dismiss();
      $('notice').textContent = tr('Check that local projects are enabled and choose a readable Python folder.', 'Kiểm tra quyền mở dự án và chọn thư mục Python có thể đọc.');
    }
  } finally {
    if (generation === identity) {
      localPanel.inert = false;
      addLocal.disabled = false;
      $('project').disabled = !targets.length;
    }
  }
};

function localProject(target, signal) {
  const actions = el('div', null, 'choices');
  const status = el('div');
  status.setAttribute('role', 'status');
  const report = el('div', null, 'subtle');
  const note = el('small', tr('Task objects remain in local Git and a mirror push can publish them.', 'Đối tượng tác vụ nằm trong Git cục bộ và có thể bị đẩy khi dùng mirror.'));
  localPanel.append(actions, note, report, status);
  const post = (path, fields) => request('conversations/projects/' + path, { selection: target.selection, ...fields }, signal);
  const activity=compactActivity(status,post,signal);
  let busy = false;
  async function perform(message, operation) {
    if (busy || signal.aborted) return;
    busy = true;
    status.textContent = message;
    for (const node of actions.children) node.disabled = true;
    try {
      await operation();
    } catch {
      status.textContent = tr('Request unconfirmed. Reopen the project to inspect saved work before retrying.', 'Chưa xác nhận yêu cầu. Mở lại dự án để kiểm tra trước khi thử lại.');
    } finally {
      busy = false;
      for (const node of actions.children) node.disabled = false;
    }
  }
  function action(en, vi, handler) {
    const button = el('button', tr(en, vi));
    button.type = 'button';
    button.onclick = () => {
      if (!busy && !signal.aborted && !localPanel.inert && actions.contains(button)) handler();
    };
    actions.append(button);
    return button;
  }
  action('Discover checks', 'Tìm kiểm thử', () => perform(tr('Looking for checks…', 'Đang tìm…'), async () => {
    report.replaceChildren();
    const result = await post('checks');
    status.textContent = '';
    report.textContent = result.status === 'missing' ? tr('No supported check found. Configure pytest.ini.', 'Chưa có kiểm thử phù hợp. Cấu hình pytest.ini.')
      : result.status === 'conflict' ? tr('Equally ranked checks.', 'Các kiểm thử cùng mức ưu tiên.') : tr('Preferred check: ', 'Kiểm thử ưu tiên: ') + result.candidates[0].id;
    for (const item of result.candidates)
      report.append(el('div', item.id + tr(' (unvalidated) · ', ' (chưa xác minh) · ') + item.sources.join(', ')));
  }));
  const saved = el('select');
  saved.setAttribute('aria-label', tr('Saved repairs', 'Tác vụ đã lưu'));
  saved.append(new Option(tr('New repair', 'Tác vụ mới'), ''));
  actions.append(saved);
  saved.hidden = true;
  let cursor, requestId, draft, publicationRequest;
  $('prompt').addEventListener('input', () => {
    draft = { taskId: saved.value, text: $('prompt').value };
  }, { signal });
  const more = action('Load more repairs', 'Xem thêm tác vụ', () => inspect(false));
  more.hidden = true;
  const start = action('Start isolated repair', 'Tạo môi trường cô lập', () => prepareStart());
  offerAutoStart=(thread,text,key,suggestion)=>{
    if(current!==thread||thread.project!==target||!target.localDelivery||busy||signal.aborted||localPanel.inert||saved.value)return false;
    $('prompt').value=text;
    requestId=key;
    void prepareStart(suggestion);
    return true;
  };
  function prepareStart(suggestion){
    return perform(tr('Preparing workspace…', 'Đang chuẩn bị…'), async () => {
    next?.remove();
    requestId ??= crypto.randomUUID();
    if(target.localDelivery&&target.instructionRequired&&!$('prompt').value.trim()){
      status.textContent=tr('Enter the repair instruction before choosing a source.','Nhập yêu cầu sửa trước khi chọn nguồn.');
      requestId=null;
      return;
    }
    const result = target.localDelivery ? await startChoices(status,$('prompt'),fields=>post('task',fields),()=>!signal.aborted,tr,requestId,suggestion??'unspecified',signal) : await post('task', { requestId });
    if(result.status==='cancelled'&&suggestion&&!signal.aborted)void request('conversations/intake',{action:'cancel',idempotencyKey:requestId}).catch(()=>{});
    if(signal.aborted)return;
    if(target.localDelivery&&result.status!=='isolated'){
      requestId=null;
      status.textContent=result.status==='cancelled'?tr('Setup cancelled.','Đã hủy thiết lập.'):
        result.status==='changed'?tr('Source or prompt changed. Choose again.','Nguồn hoặc yêu cầu thay đổi. Chọn lại.'):
        result.status==='denied'?tr('Setup disabled. Check operator permission.','Kiểm tra quyền tạo nhánh.'):
        tr('Setup held. Check for conflicts, unsupported files or a missing branch before retrying.','Kiểm tra xung đột, tệp không hỗ trợ hoặc nhánh bị thiếu.');
      return;
    }
    if (result.status === 'isolated') {
      requestId = null;
      saved.add(new Option(tr('Repair ', 'Tác vụ ') + result.taskId.slice(0, 8), result.taskId));
      saved.hidden = false;
      saved.value = result.taskId;
      if(result.branch)draft={taskId:result.taskId,text:$('prompt').value};
      ready(result);
    } else if (result.status === 'shallow') {
      status.textContent = tr('Shallow clone. Full history is required. Questions remain available.', 'Bản sao nông. Cần toàn bộ lịch sử. Bạn vẫn có thể đặt câu hỏi.');
      if (!result.history) {
        status.textContent += tr(' Fetch history manually, then retry.', ' Tải lịch sử thủ công rồi thử lại.');
        return;
      }
      const fetchHistory = action('Fetch full history', 'Tải toàn bộ lịch sử', () => {
        if (!confirm(tr('Download full history over the network from the configured remote and update local Git metadata?', 'Tải toàn bộ lịch sử qua mạng từ kho đã cấu hình và cập nhật siêu dữ liệu Git cục bộ?'))) return;
        fetchHistory.remove();
        perform(tr('Fetching history…', 'Đang tải lịch sử…'), async () => {
          const outcome = await post('task', { history: result.history, confirm: true });
          status.textContent = outcome.status === 'fetched' ? tr('History fetched. Retry workspace setup.', 'Đã tải lịch sử. Thử tạo lại môi trường.')
            : tr('Check the remote, fetch manually and reselect the project.', 'Kiểm tra kho, tải thủ công và chọn lại dự án.');
        });
      });
      next = fetchHistory;
    } else {
      status.textContent = result.status === 'denied' ? tr('Setup disabled. Ask the operator to enable workspace creation.', 'Hãy yêu cầu bật quyền tạo môi trường.')
        : tr('Workspace paused. Check files and Git configuration before retrying.', 'Tạm dừng. Kiểm tra tệp và cấu hình Git.');
    }
  });
  }
  let next;
  function ready(result) {
    const { taskId, receipt } = result;
    if(result.branch)report.textContent=tr('Integration branch · ','Nhánh tích hợp · ')+result.branch;
    start.hidden = true;
    if (!receipt || !target.instructionRequired) {
      status.textContent = tr('Workspace ready. Ask the operator to configure an isolated runner.', 'Môi trường đã sẵn sàng. Cần cấu hình bộ chạy cô lập.');
      return;
    }
    status.textContent = tr('Isolated workspace ready. Enter an instruction below and choose Run admitted repair.', 'Đã sẵn sàng. Nhập yêu cầu và chọn Chạy sửa lỗi.');
    next = action('Run admitted repair', 'Chạy sửa lỗi', () => {
      const instruction = $('prompt').value;
      if ($('prompt').disabled || draft?.taskId !== taskId || draft.text !== instruction || !instruction.trim() || new TextEncoder().encode(instruction).length > 4096 || /(?:https?:\/\/|github\.com\/)/i.test(instruction)) {
        status.textContent = tr('Enter a repair instruction without links (up to 4096 bytes).', 'Nhập yêu cầu không có liên kết (tối đa 4096 byte).');
        return;
      }
      publicationRequest={taskId,instruction};
      draft = null;
      $('prompt').value = '';
      render();
      run('progress', { taskId, receipt, instruction });
    });
    next.className = 'primary';
  }
  async function runDelivery(taskId,decision){
    if(signal.aborted||saved.value!==taskId||localPanel.inert)return;
    status.textContent=tr('Checking local delivery…','Đang kiểm tra bàn giao cục bộ…');
    const value=await post('deliver',{taskId,...decision}).catch(()=>({status:'held'}));
    if(signal.aborted||saved.value!==taskId)return;
    deliveryPanel(status,value,fields=>perform(tr('Checking local delivery…','Đang kiểm tra bàn giao cục bộ…'),()=>runDelivery(taskId,fields)),tr,lifecycle);
  }
  function lifecycle(value,panel){
    const text=publicationRequest?.taskId===value.taskId?publicationRequest.instruction:'';
    publicationRequest=null;
    publicationQuestion(panel,value.taskId,text,post,()=>!signal.aborted&&!localPanel.inert&&saved.value===value.taskId);
    const continuation=el('button',tr('Continue on this branch','Tiếp tục trên nhánh này'));
    const hint=el('div',tr('Describe the next repair below. Continuing creates a fresh workspace on this delivered revision.','Mô tả thay đổi mới bên dưới. Tạo môi trường mới từ bản đã bàn giao.'));
    continuation.type='button';
    panel.append(hint,continuation);
    continuation.onclick=()=>{
      const instruction=$('prompt').value;
      if(!continuation.isConnected||busy||localPanel.inert||signal.aborted||saved.value!==value.taskId)return;
      if(!instruction.trim()||$('prompt').disabled||new TextEncoder().encode(instruction).length>4096||/(?:https?:\/\/|github\.com\/)/i.test(instruction)){
        hint.textContent=tr('Enter a repair instruction without links (up to 4096 bytes).','Nhập yêu cầu không có liên kết (tối đa 4096 byte).');
        return;
      }
      void perform(tr('Preparing a fresh workspace…','Đang tạo môi trường mới…'),async()=>{
        const child=await post('continue',{taskId:value.taskId,binding:value.binding,instruction});
        if(signal.aborted||saved.value!==value.taskId)return;
        if(child.status!=='isolated'){
          status.textContent=tr('Cannot continue. Check the branch tip, other worktrees and permissions. Reopen saved repairs to find an existing continuation.','Không thể tiếp tục. Kiểm tra nhánh, thư mục làm việc và quyền. Mở lại tác vụ đã lưu.');
          return;
        }
        saved.add(new Option(tr('Repair ','Tác vụ ')+child.taskId.slice(0,8),child.taskId));
        saved.hidden=false;
        saved.value=child.taskId;
        draft={taskId:child.taskId,text:instruction};
        ready(child);
      });
    };
  }
  async function showReview(taskId, checks) {
    if (signal.aborted || taskId !== saved.value) return;
    status.textContent = localOutcome({verification: checks});
    if (!checks.binding) return;
    const decide = decision => run('verify', {taskId, binding: checks.binding, decision});
    if(checks.localDelivery&&checks.status==='committed'){
      await runDelivery(taskId);
      return;
    }
    if(target.localDelivery&&['approval','confirm','approved','rejecting','unfinished'].includes(checks.status)){
      for(const item of checks.changes)status.append(el('div',item.kind+' '+item.path));
      status.append(el('div',checks.message));
      const privateButton=(en,vi,decision)=>{
        const button=el('button',tr(en,vi));
        button.type='button';
        button.onclick=()=>{if(button.isConnected&&!busy&&!localPanel.inert)decide(decision);};
        status.append(button);
      };
      if(checks.status==='unfinished')privateButton('Finish verified commit','Hoàn tất commit đã xác minh','finish');
      else{
        if(checks.status!=='rejecting')privateButton('Approve verified commit','Phê duyệt commit đã xác minh','approve');
        if(!['approved','confirm'].includes(checks.status))privateButton('Reject verified commit','Từ chối commit đã xác minh','reject');
      }
      return;
    }
    if (checks.status === 'review-paused') {
      next = action('Resume review', 'Tiếp tục đánh giá', () => decide('resume-review'));
    } else if (checks.status === 'changes' && checks.repair?.status === 'available') {
      next = action('Assign corrections to coder', 'Giao yêu cầu sửa lỗi', () => decide('repair'));
    } else if (checks.status === 'corrected' && checks.canRecheck) {
      next = action('Check correction and resume reviewers', 'Kiểm thử và tiếp tục đánh giá', () => decide('recheck'));
    }
  }
  function reviewPlan(result,fields) {
    if(signal.aborted||saved.value!==result.taskId)return;
    const {taskId,receipt,instruction}=fields;
    planPanel(status,result,decision=>{
      if(!busy&&!localPanel.inert&&!signal.aborted)run('progress',{taskId,receipt,instruction,binding:result.binding,decision});
    },tr);
  }
  function run(path, fields) {
    if (saved.value !== fields.taskId) return;
    next?.remove();
    perform(tr('Running repair with checkpoints…', 'Đang sửa và lưu tiến độ…'), async () => {
      if(path==='progress'||path==='resume')activity.watch(fields.taskId);
      let result;
      try {
        result = await post(path,path==='progress'?{...fields,locale:lang.value}:fields);
      } finally {
        if(path==='progress'||path==='resume')activity.finish();
      }
      if(result.status==='plan-approval')reviewPlan(result,fields);
      else if(investigationHold(result.reason,tr))status.textContent=investigationHold(result.reason,tr);
      else if (path === 'verify' || result.verification) await showReview(fields.taskId, result.verification || result);
      else if(result.reason==='instruction-changed'){
        status.textContent=tr('Restore the approved instruction and reopen the repair, or start a new repair.','Khôi phục yêu cầu đã duyệt và mở lại tác vụ hoặc tạo tác vụ mới.');
      }else if(target.localDelivery&&result.reason==='prerequisite'){
        status.textContent=tr('The bug did not reproduce on the chosen source. Select New repair to choose a different starting point.','Không tái hiện được lỗi. Chọn tác vụ mới để chọn lại nguồn.');
      }else status.textContent = localOutcome(result);
    });
  }
  async function reopen() {
    const taskId = saved.value;
    activity.restore(taskId);
    next?.remove();
    start.hidden = !!taskId;
    if (!taskId) {
      status.textContent = '';
      return;
    }
    const result = await post('recover', { taskId });
    if (signal.aborted || taskId !== saved.value) return;
    if(result.status==='plan-approval'&&result.taskId===taskId)reviewPlan(result,result);
    else if(result.status==='delivered'&&result.taskId===taskId){
      deliveryPanel(status,result,null,tr,lifecycle);
    } else if (result.taskId !== taskId) {
      status.textContent = localOutcome(result);
    } else if (result.status === 'isolated') {
      ready(result);
    } else if (result.status === 'recovered' && result.revision) {
      status.textContent = tr('Recovered · Next step: ', 'Đã khôi phục · Bước tiếp theo: ') + result.next;
      next = action('Resume saved repair', 'Tiếp tục tác vụ', () => run('resume', { taskId, revision: result.revision }));
    } else if (!result.verification && result.status === 'held' && ['claimed','verification'].includes(result.reason)) {
      await showReview(taskId, await post('verify', {taskId}));
    } else if(target.localDelivery&&result.verification) await showReview(taskId,await post('verify',{taskId}));
    else status.textContent = localOutcome(result);
  }
  saved.onchange = () => {
    draft = null;
    $('prompt').value = '';
    render();
    perform(tr('Opening saved repair…', 'Đang mở tác vụ…'), reopen);
  };
  function inspect(first) {
    perform(tr('Checking saved repairs…', 'Đang tìm tác vụ…'), async () => {
      const list = await post('recover', { cursor });
      if (signal.aborted) return;
      for (const id of list.tasks) saved.add(new Option(tr('Repair ', 'Tác vụ ') + id.slice(0, 8), id));
      cursor = list.cursor;
      more.hidden = !cursor;
      saved.hidden = saved.length === 1;
      status.textContent = '';
      if (first && !cursor && list.tasks.length === 1) {
        saved.selectedIndex = 1;
        await reopen();
      }
    });
  }
  inspect(true);
}
`;
