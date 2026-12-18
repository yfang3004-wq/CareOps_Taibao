'use strict';
/* 栖云颐养 · 极简联动工作线
   所有读写都走真实后端 API；写入携带 expected_workspace_revision，短轮询发现 revision 变化即重读。 */
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const S = { me: null, csrf: '', facility: null, demo: [], view: 'front', rev: 0, d: {}, open: '', form: null, side: 'elder', resident: '', busy: false, drawer: false, epoch: 0 };
const POLL_MS = 4000, LATE_MIN = 30;
const OBS_TYPES = ['食欲异常', '情绪异常', '睡眠异常', '排泄异常', '皮肤异常', '疼痛不适', '行动变化', '跌倒疑似跌倒', '其他'];
const FAULTS = ['灯不亮了', '水龙头漏水', '空调不好用', '呼叫铃没反应'];
const MODULES = [
  ['院长工作台', '待办、日程、机构运行与部门概况'], ['护理部', '护理计划、评估、已选服务、交班台账'],
  ['后勤部', '维修、保洁、周食谱、采购、供餐'], ['活动部', '日历、策划、签到、档案'],
  ['销售部', '床位、客户、咨询跟进、缴费、入住准备'], ['康复科', '康复记录与预约排程'],
  ['医务室', '医务处置与随访'], ['长者与家属端', '原长者微端与家属透明端']];

const rid = () => 'ln' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12).padEnd(10, '0');
const short = n => String(n || '').split('（')[0].split('(')[0].trim();
const acct = () => 'account:' + S.me.id;
const isBoss = () => ['admin', 'supervisor'].includes(S.me.role);
function nameOf(a) {
  if (!a) return '';
  const id = a.startsWith('account:') ? a.slice(8) : a;
  const u = (S.d.directory || []).find(x => x.id === id) || (S.d.staff || []).find(x => x.id === id);
  return u ? short(u.display_name || u.label) : (a.startsWith('account:') ? '同事' : a);
}
function now() {
  const p = new Intl.DateTimeFormat('sv-SE', { timeZone: S.facility?.timezone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  return p.replace(' ', 'T');
}
const hm = s => String(s || '').replace(' ', 'T').slice(11, 16);
const mins = s => { const t = hm(s); return t ? +t.slice(0, 2) * 60 + +t.slice(3, 5) : 0; };
function dateLine() {
  const n = now(), d = new Date(n.slice(0, 10) + 'T00:00:00');
  return `${+n.slice(5, 7)}月${+n.slice(8, 10)}日 周${'日一二三四五六'[d.getDay()]}`;
}
function partOfDay() { const h = +now().slice(11, 13); return h < 11 ? '上午好' : h < 13 ? '中午好' : h < 18 ? '下午好' : '晚上好'; }
function nextShift() { const h = +now().slice(11, 13); return h < 6 ? '早班' : h < 16 ? '晚班' : '夜班'; }

async function api(path, method = 'GET', body) {
  const epoch = S.epoch, opts = { method, credentials: 'same-origin', headers: {} };
  if (method !== 'GET') { opts.headers['Content-Type'] = 'application/json'; opts.headers['X-CSRF-Token'] = S.csrf; opts.body = JSON.stringify(body ?? {}); }
  let r;
  try { r = await fetch('/api' + path, opts); } catch { throw Object.assign(Error('连不上服务，这次操作没有保存。'), { status: 0 }); }
  const data = await r.json().catch(() => ({ detail: '服务返回异常' }));
  if (epoch !== S.epoch) throw Object.assign(Error('身份已切换'), { status: -1 });
  if (!r.ok) throw Object.assign(Error(typeof data.detail === 'string' ? data.detail : '输入未通过校验'), { status: r.status });
  if (Number.isInteger(data.revision) && method === 'GET') S.seen = Math.max(S.seen || 0, data.revision);
  return data;
}
const money = v => { const n = Number(v); return Number.isFinite(n) ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : esc(v); };
const soft = p => p.catch(e => { if (e.status === 401 || e.status === -1) throw e; return null; });

let receiptTimer;
function receipt(text, bad = false) {
  const el = $('receipt'); el.textContent = text; el.className = bad ? 'bad' : ''; el.hidden = false;
  clearTimeout(receiptTimer); receiptTimer = setTimeout(() => { el.hidden = true; }, bad ? 7000 : 5000);
}

/* ---------- 读取 ---------- */
async function loadFlows() {
  const list = await soft(api('/line/flows'));
  if (!list) return [];
  const today = now().slice(0, 10);
  const keep = list.items.filter(i => i.kind === 'maintenance' && (i.status !== 'closed' || String(i.closed_at).slice(0, 10) === today));
  const details = await Promise.all(keep.map(i => soft(api('/workflows/' + encodeURIComponent(i.id)))));
  return details.filter(Boolean).map(x => x.item);
}
async function load() {
  S.seen = 0;
  const role = S.me.role, d = {};
  const jobs = [soft(api('/line/urges')).then(x => { d.urges = x?.items || []; }), soft(api('/directory')).then(x => { d.directory = Array.isArray(x) ? x : []; })];
  if (S.view === 'home') {
    jobs.push(api('/portal/residents').then(async x => {
      d.residents = x.residents;
      if (!d.residents.some(r => r.id === S.resident)) S.resident = (d.residents.find(r => r.id === localStorage.getItem('line.resident')) || d.residents[0] || {}).id || '';
      if (!S.resident) return;
      const q = '?resident_id=' + encodeURIComponent(S.resident);
      [d.elder, d.family, d.familyRepairs] = await Promise.all([api('/portal/elder' + q), api('/portal/family' + q), soft(api('/line/family-repairs' + q)).then(x => x?.items || [])]);
    }));
  } else {
    if (role !== 'caregiver' && role !== 'viewer') jobs.push(loadFlows().then(x => { d.flows = x; }));
    if (['caregiver', 'supervisor', 'admin'].includes(role)) jobs.push(soft(api('/nursing?mode=caregiver')).then(x => { d.mine = x; d.staff = x?.staff || []; }));
    if (isBoss()) jobs.push(soft(api('/nursing?mode=station')).then(x => { d.station = x; }));
    if (S.view === 'manager' && role === 'admin') jobs.push(soft(api('/director/overview')).then(x => { d.overview = x; }));
  }
  await Promise.all(jobs);
  S.d = d; S.rev = S.seen; S.day = now().slice(0, 10);
}
async function refresh() { await load(); render(); }

/* ---------- 写入：乐观锁 + 一行联动回执 ---------- */
async function act(run, done) {
  if (S.busy) return;
  S.busy = true;
  try {
    const text = await run();
    S.form = null;
    await load(); render();
    if (text || done) receipt(text || done);
  } catch (e) {
    if (e.status === -1) return;
    if (e.status === 401) return boot();
    await load().catch(() => {}); render();
    receipt(e.status === 409 ? '别人刚更新了这条线，已为你刷新；请核对后再点一次。' : e.message, true);
  } finally { S.busy = false; }
}
async function nursing(action, id, values, mode = 'caregiver') {
  const r = await api('/departments/command', 'POST', { request_id: rid(), expected_workspace_revision: S.rev, kind: 'nursing', action, ...(id ? { id } : {}), values: { ...values, mode } });
  S.rev = r.revision; return r;
}
async function flowCmd(flow, type, data) {
  const r = await api('/commands', 'POST', { type, request_id: rid(), expected_workspace_revision: S.rev, instance_id: flow.id, expected_revision: flow.revision, data });
  S.rev = r.revision;
  return (await api('/workflows/' + encodeURIComponent(flow.id))).item;
}
async function elderAction(action, values) {
  const r = await api('/portal/elder/action', 'POST', { request_id: rid(), expected_workspace_revision: S.rev, resident_id: S.d.elder.resident.id, action, values });
  S.rev = r.revision; return r;
}
const flowById = id => (S.d.flows || []).find(f => f.id === id);
const taskOf = f => f.tasks[0] || {};
const maintUser = () => (S.d.directory || []).find(u => u.role === 'maintenance');
function needsDispatch(f) {
  const t = taskOf(f), m = maintUser();
  return !!m && f.status === 'active' && t.status === '待处理' && t.owner !== 'account:' + m.id && f.allowed_actions.includes('assign_task');
}
function pickReceiver(task) {
  const unit = (S.d.mine?.residents || []).find(r => r.id === task.resident_id)?.unit || '';
  const ok = (S.d.staff || []).filter(u => u.id !== S.me.id && (u.units.includes('*') || u.units.includes(unit)));
  return ok.find(u => u.role === 'caregiver') || ok.find(u => u.role === 'supervisor') || ok[0];
}

const ACT = {
  async complete(id) {
    await act(async () => { await nursing('task_complete', id, { date: S.d.mine.date }); return '已记录完成 · 家属端今日照护同步更新'; });
  },
  async refuse(id) {
    const t = S.d.mine.tasks.find(x => x.id === id), to = pickReceiver(t), shift = nextShift();
    if (!to) return receipt('没有可接班的同事账号，请到「全部模块 · 护理部」处理。', true);
    await act(async () => {
      await nursing('task_incomplete', id, { date: S.d.mine.date, reason: '老人拒绝', next_step: '下一班跟进', next_action: `老人暂不愿意，请${shift}稍后再试，不要强行催促`, receiver_id: to.id, shift });
      return `已自动生成${shift}交班给${short(to.label)} · 家属端已同步温和说明`;
    });
  },
  async receive(id) {
    await act(async () => { await nursing('handover_receive', id, {}); return '已确认接班 · 管理者端的「未接班」提醒已消除'; });
  },
  form(id, kind) { S.form = S.form?.id === id && S.form.kind === kind ? null : { id, kind }; render(); document.querySelector('.panel input[type=text]')?.focus(); },
  async report(id, refer) {
    const t = (S.d.mine?.tasks || []).concat(S.d.station?.tasks || []).find(x => x.id === id);
    const type = $('f-type').value, text = $('f-text').value.trim();
    if (!text) return receipt('请用一句话写下看到的情况。', true);
    const mode = S.me.role === 'caregiver' ? 'caregiver' : 'station';
    await act(async () => {
      const r = await nursing('observation_create', '', { resident_id: t.resident_id, type, description: text }, mode);
      if (!refer) return '异常已报护士站 · 管理者端同步可见';
      await nursing('refer_medical', r.record.id, { summary: text.slice(0, 1000) }, 'station');
      return '已登记异常并转医务室 · 管理者端显示「待巡诊」';
    });
  },
  async refer(id) {
    const o = S.d.station.observations.find(x => x.id === id);
    await act(async () => { await nursing('refer_medical', id, { summary: o.description.slice(0, 1000) }, 'station'); return '已转医务室 · 管理者端显示「待巡诊」'; });
  },
  async known(id) {
    await act(async () => { await nursing('observation_handle', id, { status: 'known' }, 'station'); return '已标记知晓 · 继续由护理员观察'; });
  },
  async dispatch(id) {
    let f = flowById(id); const m = maintUser(), t = taskOf(f), s = f.subject || {};
    await act(async () => {
      if (f.resident_id && f.repair_access?.user_id !== m.id) {
        const said = String(s.description || f.title).replace(/^长者微端发起居室检修：/, '').trim();
        const fault = FAULTS.includes(said) ? said : '居室设施报修，具体情况请向生活管家确认';
        f = await flowCmd(f, 'share_repair', { recipient_user_id: m.id, location: s.location || '居室', equipment: '居室设施', fault, access_window: '入室前先敲门并征得长者同意', contact_role: '生活管家', reason: '报修派给维修' });
      }
      await flowCmd(f, 'assign_task', { task_id: t.task_id, owner_user_id: m.id, reason: '报修派给维修' });
      return `已派给${short(m.display_name)} · 维修端只收到必要信息，不含长者档案`;
    });
  },
  async start(id) {
    const f = flowById(id);
    await act(async () => { await flowCmd(f, 'start_task', { task_id: taskOf(f).task_id }); return '已接单 · 长者端进度变为「处理中」'; });
  },
  async sendCheck(id) {
    const f = flowById(id), text = $('f-text').value.trim();
    if (!text) return receipt('请用一句话写下修了什么。', true);
    await act(async () => { await flowCmd(f, 'submit_task', { task_id: taskOf(f).task_id, result: text, evidence_kind: 'note', evidence_value: text }); return '已送验收 · 等另一人现场核对，本人不能自验'; });
  },
  async check(id) {
    let f = flowById(id);
    await act(async () => {
      f = await flowCmd(f, 'review_task', { task_id: taskOf(f).task_id, decision: 'approve', reason: '现场核对无误' });
      if (!f.can_submit) return '已核对维修结果';
      await flowCmd(f, 'submit_workflow', {});
      return '已现场核对 · 已送另一人做最终验收';
    });
  },
  async reject(id) {
    const f = flowById(id);
    await act(async () => { await flowCmd(f, 'review_task', { task_id: taskOf(f).task_id, decision: 'reject', reason: '现场核对未通过，请重修' }); return '已退回重修 · 维修端重新出现此单'; });
  },
  async submitFlow(id) {
    const f = flowById(id);
    await act(async () => { await flowCmd(f, 'submit_workflow', {}); return '已送最终验收 · 需另一人确认'; });
  },
  async accept(id) {
    const f = flowById(id);
    await act(async () => { await flowCmd(f, 'review_workflow', { decision: 'approve', reason: '跨人验收通过' }); return f.resident_id ? '验收通过 · 长者端与家属端显示「已完成」' : '验收通过 · 此单已闭环'; });
  },
  async urge(id, type) {
    await act(async () => {
      const r = await api('/line/urge', 'POST', { request_id: rid(), expected_workspace_revision: S.rev, target_type: type, target_id: id });
      S.rev = r.revision; return '已催办 · 对方工作线上会看到这条提醒';
    });
  },
  open(id) { S.open = S.open === id ? '' : id; render(); document.querySelector(`button.r-main[data-arg="${CSS.escape(id)}"]`)?.focus(); },
  async signup(id) {
    await act(async () => { await elderAction('signup_activity', { activity_id: id }); return '已报名 · 活动部名单同步更新'; });
  },
  async fault(text) {
    text = (text || $('f-text')?.value || '').trim();
    if (!text) return receipt('请说一下是什么坏了。', true);
    await act(async () => { await elderAction('submit_concierge_request', { request: text, need_repair: true }); return '已告诉管家 · 报修已进入一线与管理者工作线'; });
  },
  side(v) { S.side = v; render(); },
  drawer() { S.drawer = !S.drawer; render(); if (S.drawer) document.querySelector('.drawer a')?.focus(); },
  async view(v) { $('receipt').hidden = true; await switchView(v); },
  async as(username) { $('receipt').hidden = true; await switchUser(username); await refresh(); },
  async logout() { await soft(api('/auth/logout', 'POST', {})); S.epoch++; S.me = null; localStorage.removeItem('line.view'); renderLogin(); },
};

/* ---------- 身份与视角 ---------- */
const FRONT_ROLES = ['caregiver', 'maintenance', 'supervisor'];
function viewsFor() {
  if (S.demo.length) return ['front', 'manager', 'home'];
  const r = S.me.role;
  return r === 'admin' ? ['manager', 'front', 'home'] : r === 'maintenance' ? ['front'] : ['front', 'home'];
}
async function switchUser(username) {
  S.epoch++;
  const r = await api('/auth/demo-switch', 'POST', { username });
  S.me = r.user; S.csrf = r.csrf; S.open = ''; S.form = null;
  if (FRONT_ROLES.includes(r.user.role)) localStorage.setItem('line.front', username);
}
async function switchView(v) {
  S.view = v; S.open = ''; S.form = null; S.drawer = false; localStorage.setItem('line.view', v);
  if (S.demo.length) {
    const front = S.demo.filter(a => FRONT_ROLES.includes(a.role));
    const want = v === 'front' ? (front.find(a => a.username === localStorage.getItem('line.front')) || front.find(a => a.role === 'caregiver') || front[0]) : S.demo.find(a => a.role === 'admin');
    if (want && want.username !== S.me?.username) await switchUser(want.username);
  }
  await refresh();
}
async function boot() {
  S.epoch++;
  const demo = await fetch('/api/auth/demo-accounts', { credentials: 'same-origin' }).then(r => r.json()).catch(() => ({}));
  S.demo = demo?.enabled ? demo.accounts.filter(a => a.role !== 'viewer') : [];
  let me = null;
  try { me = await api('/auth/me'); } catch (e) { if (e.status !== 401) throw e; }
  if (!me && !S.demo.length) return renderLogin();
  if (me) { S.me = me.user; S.csrf = me.csrf; S.facility = me.facility; }
  let v = localStorage.getItem('line.view');
  if (!S.demo.length) { const ok = viewsFor(); if (!ok.includes(v)) v = ok[0]; }
  else if (!['front', 'manager', 'home'].includes(v)) v = 'front';
  if (S.demo.length && !me) await switchUser((S.demo.find(a => a.role === 'caregiver') || S.demo[0]).username);
  if (!S.facility) S.facility = (await api('/auth/me')).facility;
  await switchView(v);
}

/* ---------- 渲染 ---------- */
const btn = (label, a, arg, cls = 'b', extra = '') => `<button type="button" class="${cls}" data-act="${a}" data-arg="${esc(arg)}" ${extra}>${esc(label)}</button>`;
function urgeNote(type, id) {
  const u = (S.d.urges || []).filter(x => x.target_type === type && x.target_id === id).pop();
  return u ? `<p class="r-flag">${esc(u.text)} · ${hm(u.at)}</p>` : '';
}
function row({ time, title, sub, flag = '', actions = '', cls = '', extra = '', openId = '' }) {
  const main = `<p class="r-title">${esc(title)}</p>${sub ? `<p class="r-sub">${esc(sub)}</p>` : ''}${flag}`;
  return `<li><div class="row ${cls}"><span class="r-time">${esc(time || '')}</span>${openId
    ? `<button type="button" class="r-main" data-act="open" data-arg="${esc(openId)}" aria-expanded="${S.open === openId}">${main}</button>`
    : `<div class="r-main">${main}</div>`}<div class="r-act">${actions}</div></div>${extra}</li>`;
}
function topBar() {
  const names = { front: '一线', manager: '管理者', home: '长者 · 家属' };
  const views = viewsFor().map(v => `<button type="button" data-act="view" data-arg="${v}" aria-current="${S.view === v}">${names[v]}</button>`).join('');
  const front = S.demo.filter(a => FRONT_ROLES.includes(a.role)).sort((a, b) => FRONT_ROLES.indexOf(a.role) - FRONT_ROLES.indexOf(b.role));
  const jobs = { caregiver: '护理', maintenance: '维修', supervisor: '护士站' };
  const who = S.demo.length && S.view === 'front'
    ? `<div class="who"><span>演示身份</span>${front.map(a => `<button type="button" data-act="as" data-arg="${esc(a.username)}" aria-pressed="${a.username === S.me.username}">${esc(short(a.display_name))} · ${jobs[a.role]}</button>`).join('')}</div>` : '';
  return `<header class="top"><span class="brand">栖云颐养</span><nav class="views" aria-label="视角">${views}</nav><button type="button" class="link" data-act="drawer" aria-haspopup="dialog">全部模块</button></header>${who}`;
}
function drawerHtml() {
  if (!S.drawer) return '';
  return `<div class="shade" data-act="drawer"></div><aside class="drawer" role="dialog" aria-label="全部模块"><h2>全部模块</h2><p>原 8 个专业模块完整保留，沿用当前登录身份进入。</p><ul>${MODULES.map(m => `<li><a href="/legacy"><strong>${m[0]}</strong><span>${m[1]}</span></a></li>`).join('')}</ul><div class="foot">${btn('退出登录', 'logout', '', 't')}${btn('收起', 'drawer', '', 't')}</div></aside>`;
}

function obsPanel(id) {
  if (S.form?.id !== id || S.form.kind !== 'obs') return '';
  return `<div class="panel"><label for="f-type">看到的情况</label><select id="f-type">${OBS_TYPES.map(t => `<option>${t}</option>`).join('')}</select><input type="text" id="f-text" maxlength="200" placeholder="一句话，例如：午后说左膝酸胀" aria-label="异常一句话">${btn('报给护士站', 'report', id, 'b primary')}${isBoss() ? btn('报并转医务', 'reportRefer', id) : ''}${btn('取消', 'form', id + '|obs', 't')}</div>`;
}
function resLabel(src, rid_) { const r = (src?.residents || []).find(x => x.id === rid_); return r ? `${r.label} ${r.room || ''}`.trim() : rid_; }

function flowRow(f, manager) {
  const t = taskOf(f), s = f.subject || {}, a = f.allowed_actions, mine = t.owner === acct();
  const stage = f.repair_display_stage, id = f.id;
  let actions = '', cls = '', state = '';
  if (needsDispatch(f)) actions = btn(`派给${short(maintUser().display_name)}`, 'dispatch', id, 'b primary');
  else if (mine && a.includes('start_task')) actions = btn(t.status === '待处理' ? '接单' : '继续修', 'start', id, 'b primary');
  else if (mine && a.includes('submit_task')) actions = btn('修好了，送验收', 'form', id + '|fix', 'b primary');
  else if (a.includes('review_task')) actions = btn('核对无误', 'check', id, 'b primary') + btn('退回重修', 'reject', id, 't');
  else if (f.can_review) actions = btn('验收通过', 'accept', id, 'b primary');
  else if (a.includes('submit_workflow') && (isBoss() || mine)) actions = btn('送最终验收', 'submitFlow', id, 'b primary');
  else {
    cls = f.status === 'closed' ? 'done' : 'wait';
    state = f.status === 'closed' ? '已验收' : f.status === 'pending_review' ? '等另一人最终验收，本人不可自验' : stage === 'inspect' ? '等待现场核对' : stage === 'doing' ? `${nameOf(t.owner)}在修` : `等${nameOf(t.owner) || '维修'}接单`;
  }
  if (state) actions = `<span class="r-state ${f.status === 'closed' ? 'ok' : ''}">${esc(state)}</span>`;
  const due = f.repair_due_at && f.status !== 'closed' && f.repair_due_at.replace(' ', 'T') < now();
  if (due) cls += ' late';
  if (manager && f.status !== 'closed' && isBoss()) actions += btn('催办', 'urge', id + '|flow', actions.includes('primary') ? 't' : 'b warn');
  const brief = f.maintenance_brief;
  const title = brief ? `报修：${brief.fault}` : s.title && s.title !== '管家登记设施报修' ? s.title : (s.description || f.title).replace(/^长者微端发起居室检修：/, '报修：');
  const sub = [brief ? brief.location : s.location, brief ? brief.access_window : '', due ? `应于 ${f.repair_due_at.slice(5, 16)} 前修好` : ''].filter(Boolean).join(' · ');
  const fix = S.form?.id === id && S.form.kind === 'fix' ? `<div class="panel"><input type="text" id="f-text" maxlength="200" placeholder="一句话写下修了什么，例如：已更换感应模块，测试正常" aria-label="修理结果">${btn('送验收', 'sendCheck', id, 'b primary')}${btn('取消', 'form', id + '|fix', 't')}</div>` : '';
  return row({ time: hm(f.started_at) && f.started_at.slice(0, 10) === now().slice(0, 10) ? hm(f.started_at) : f.started_at.slice(5, 10), title, sub, flag: urgeNote('flow', id), actions, cls, extra: fix + (manager && S.open === id ? timeline(flowEvents(f), 'flow', id) : ''), openId: manager ? id : '' });
}
function flowEvents(f) {
  const t = taskOf(f), ev = [[f.started_at, f.resident_id ? '长者报修，管家登记' : '报修登记']];
  for (const e of f.responsibility_events || []) ev.push([e.at, { share_repair: '向维修发布必要信息', assign_task: `派给${nameOf(e.to_owner)}`, revoke_repair: '撤回维修信息', takeover_task: `${nameOf(e.to_owner)}接续责任` }[e.action] || e.action]);
  if (t.accepted_at) ev.push([t.accepted_at, `${nameOf(t.accepted_by || t.owner)}接单`]);
  if (t.completed_at) ev.push([t.completed_at, `${nameOf(t.completed_by)}修好，送验收`]);
  for (const r of f.reviews || []) ev.push([r.at, `${nameOf(r.actor)}${r.task_id ? (r.decision === 'approve' ? '现场核对无误' : r.decision === 'reject' ? '退回重修' : '批准免做') : (r.decision === 'approve' ? '最终验收通过' : '最终验收退回')}`]);
  return ev;
}
function timeline(events, type, id) {
  const urges = (S.d.urges || []).filter(u => u.target_type === type && u.target_id === id).map(u => [u.at, u.text, true]);
  const all = events.concat(urges).filter(e => e[0]).map(e => [String(e[0]).replace(' ', 'T').slice(0, 16), e[1], e[2]]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return `<ol class="tl">${all.map(e => `<li class="${e[2] ? 'urge' : ''}"><time>${e[0].slice(5, 10)} ${e[0].slice(11)}</time><span>${esc(e[1])}</span></li>`).join('')}</ol>`;
}
function isLate(t) { return t.status === 'pending' && t.date === now().slice(0, 10) && mins(now()) - mins(t.scheduled_at) > LATE_MIN; }

function frontView() {
  const d = S.d, role = S.me.role, mine = d.mine, todo = [], wait = [], done = [];
  if (role === 'viewer') return `<div class="ph"><h1>只读账号</h1><p>请从右上角「全部模块」查看。</p></div>`;
  const handovers = (mine?.handovers || []);
  for (const h of handovers.filter(h => h.status === '待接收' && h.receiver === acct()))
    todo.push(row({ time: hm(h.created_at), title: `接班 · ${h.resident_label}（转${h.shift}）`, sub: `${nameOf(h.sender)}交来：${h.observation}；${h.request}`, flag: urgeNote('handover', h.id), actions: btn('确认接班', 'receive', h.id, 'b primary') }));
  if (isBoss()) for (const o of (d.station?.observations || []).filter(o => o.status === 'new'))
    todo.push(row({ time: hm(o.created_at), title: `新异常 · ${resLabel(d.station, o.resident_id)} · ${o.type}`, sub: o.description, flag: urgeNote('observation', o.id), actions: btn('转医务', 'refer', o.id, 'b primary') + btn('已知晓', 'known', o.id, 't') }));
  for (const f of d.flows || []) {
    const html = flowRow(f, false);
    (f.status === 'closed' ? done : html.includes('b primary') ? todo : wait).push(html);
  }
  for (const t of mine?.tasks || []) {
    const who = resLabel(mine, t.resident_id), id = t.id;
    if (t.status === 'pending') {
      const late = isLate(t);
      todo.push(row({ time: t.slot, title: `${who} · ${t.title}`, sub: late ? `已超过计划时间 ${mins(now()) - mins(t.scheduled_at)} 分钟` : '', flag: urgeNote('nursing_task', id), cls: late ? 'late' : '', actions: btn('完成', 'complete', id, 'b primary') + btn('老人暂不愿意', 'refuse', id) + btn('报异常', 'form', id + '|obs', 't'), extra: obsPanel(id) }));
    } else if (t.status === 'incomplete') {
      const h = handovers.find(x => x.from_task_id === id);
      wait.push(row({ time: t.slot, title: `${who} · ${t.title}`, sub: `${t.reason}，${t.next_step}`, cls: 'wait', actions: `<span class="r-state">${h ? (h.status === '待接收' ? `等${nameOf(h.receiver)}接班` : `${nameOf(h.receiver)}已接班`) : '已登记'}</span>` }));
    } else done.push(row({ time: t.slot, title: `${who} · ${t.title}`, cls: 'done', actions: `<span class="r-state ok">已完成 ${hm(t.performed_at || t.completed_at)}</span>` }));
  }
  for (const o of (mine?.observations || []).filter(o => o.created_by === acct() && ['new', 'medical'].includes(o.status) && role === 'caregiver'))
    wait.push(row({ time: hm(o.created_at), title: `${resLabel(mine, o.resident_id)} · ${o.type}`, sub: o.description, cls: 'wait', actions: `<span class="r-state">${o.status === 'medical' ? '已转医务' : '护士站处理中'}</span>` }));
  const job = { caregiver: '护理', maintenance: '维修', supervisor: '护士站', admin: '管理' }[role] || '';
  return `<div class="ph"><h1>现在要办</h1><p>${esc(short(S.me.display_name))} · ${job} · ${dateLine()} · ${todo.length ? `${todo.length} 件待办` : '暂无待办'}</p></div>
  ${todo.length ? `<ul class="rows" id="todo">${todo.join('')}</ul>` : '<p class="calm">此刻没有要办的事。</p>'}
  ${wait.length ? `<h2>在等别人<small>${wait.length} 件</small></h2><ul class="rows" id="wait">${wait.join('')}</ul>` : ''}
  ${done.length ? `<details class="more"><summary>今天已办结 ${done.length} 件</summary><ul class="rows">${done.join('')}</ul></details>` : ''}`;
}

function managerView() {
  const d = S.d, st = d.station, rows = [], other = [], today = now().slice(0, 10);
  if (!isBoss()) return `<div class="ph"><h1>管理者视角</h1><p>当前账号没有管理权限。</p></div>`;
  const urgeBtn = (id, type) => btn('催办', 'urge', id + '|' + type, 'b warn');
  for (const f of (d.flows || []).filter(f => f.status !== 'closed')) rows.push(flowRow(f, true));
  for (const h of (st?.handovers || []).filter(h => h.status === '待接收')) {
    const id = h.id, mineToTake = h.receiver === acct();
    rows.push(row({ time: hm(h.created_at), title: `交班未接收 · ${h.resident_label}（转${h.shift}）`, sub: `${nameOf(h.sender)} → ${nameOf(h.receiver)}：${h.request}`, flag: urgeNote('handover', id), openId: 'h:' + id,
      actions: mineToTake ? btn('确认接班', 'receive', id, 'b primary') : urgeBtn(id, 'handover'),
      extra: S.open === 'h:' + id ? timeline([[h.created_at, `${nameOf(h.sender)}写了交班：${h.observation}`], [h.created_at, `等${nameOf(h.receiver)}确认接班（写交班不等于接班）`]], 'handover', id) : '' }));
  }
  const med = Object.fromEntries((d.overview?.todos || []).filter(t => t.id.startsWith('live-obs-')).map(t => [t.id.slice(9), t]));
  for (const o of (st?.observations || []).filter(o => o.status === 'new' || o.status === 'reassess' || (o.status === 'medical' && (!d.overview || med[o.id])))) {
    const id = o.id, isNew = o.status === 'new';
    rows.push(row({ time: o.created_at.slice(0, 10) === today ? hm(o.created_at) : o.created_at.slice(5, 10), title: `${isNew ? '异常待护士站研判' : o.status === 'medical' ? '已转医务，待巡诊' : '异常待复评'} · ${resLabel(st, o.resident_id)} · ${o.type}`, sub: o.description, flag: urgeNote('observation', id), openId: 'o:' + id,
      actions: (isNew ? btn('转医务', 'refer', id, 'b primary') : '') + btn('催办', 'urge', id + '|observation', isNew ? 't' : 'b warn'),
      extra: S.open === 'o:' + id ? timeline((o.history || []).map(x => [x.at, `${nameOf(x.actor)}${{ observation_create: '登记异常', refer_medical: '转医务室', observation_handle: '护士站处理' }[x.action] || x.action}`]), 'observation', id) : '' }));
  }
  for (const t of (st?.tasks || []).filter(isLate)) {
    const id = t.id;
    rows.push(row({ time: t.slot, cls: 'late', title: `照护超时 · ${resLabel(st, t.resident_id)} · ${t.title}`, sub: `${nameOf(t.owner)}负责，已超过计划时间 ${mins(now()) - mins(t.scheduled_at)} 分钟`, flag: urgeNote('nursing_task', id), openId: 't:' + id, actions: urgeBtn(id, 'nursing_task'),
      extra: S.open === 't:' + id ? timeline([[t.scheduled_at, `计划时间，${nameOf(t.owner)}负责`]], 'nursing_task', id) : '' }));
  }
  for (const t of (d.overview?.todos || []).filter(t => /^live-(res|pay|stay|conc)-/.test(t.id)))
    other.push(row({ time: String(t.created_at).slice(5, 10), title: t.title, sub: t.description, cls: 'wait', actions: `<a class="t" href="/legacy">去专业台账</a>` }));
  const tasks = st?.tasks || [], zones = d.overview?.ccrc_zones || [];
  const beds = zones.reduce((n, z) => n + z.total, 0), occ = zones.reduce((n, z) => n + z.occupied, 0);
  return `<div class="ph"><h1>${rows.length ? `需要你过问的 ${rows.length} 件` : '此刻一切如常'}</h1><p>${esc(short(S.me.display_name))} · ${dateLine()} · 只列卡住、超时和待验收的事；点开一行看时间线</p></div>
  ${rows.length ? `<ul class="rows" id="stuck">${rows.join('')}</ul>` : '<p class="calm">没有卡住的联动。正常流水不在这里出现。</p>'}
  ${other.length ? `<details class="more"><summary>床位、款项与管家事项 ${other.length} 件，在专业台账处理</summary><ul class="rows">${other.join('')}</ul></details>` : ''}
  <dl class="facts"><div><dt>今日照护</dt><dd>${tasks.filter(t => t.status === 'completed').length} / ${tasks.length}</dd></div><div><dt>未接收交班</dt><dd>${(st?.handovers || []).filter(h => h.status === '待接收').length}</dd></div><div><dt>在修报修</dt><dd>${(d.flows || []).filter(f => f.status !== 'closed').length}</dd></div>${beds ? `<div><dt>床位占用</dt><dd>${occ} / ${beds}</dd></div>` : ''}${d.overview ? `<div><dt>外院保床</dt><dd>${d.overview.out_of_hospital_count}</dd></div>` : ''}</dl>`;
}

function homeView() {
  const d = S.d, e = d.elder, f = d.family;
  if (!e || !f) return `<div class="ph"><h1>长者 · 家属</h1><p>当前没有在院长者。</p></div>`;
  const today = now().slice(0, 10);
  const meals = String(e.menu?.content || '').split('\n').map(l => l.match(/^【(早餐|午餐|晚餐)】(.+)$/)).filter(Boolean);
  const acts = e.activities.filter(a => a.scheduled_at.slice(0, 10) >= today && ['planned', 'running'].includes(a.status)).sort((a, b) => a.scheduled_at < b.scheduled_at ? -1 : 1).slice(0, 2);
  const reqs = e.concierge_requests.filter(c => c.repair);
  const closedToday = new Set((d.familyRepairs || []).filter(r => String(r.closed_at).slice(0, 10) === today).map(r => r.id));
  const shown = reqs.filter(c => c.repair.stage_key !== 'done' || c.date === today || closedToday.has(c.id)), live = shown.filter(c => c.repair.stage_key !== 'done');
  const labels = ['已告诉管家', '师傅在办', '检查中', '办好了'];
  const steps = c => `<ol class="steps" aria-label="报修进度">${labels.map((l, i) => `<li class="${i < c.repair.step_index ? 'on' : ''} ${i === c.repair.step_index - 1 ? 'now' : ''}">${l}</li>`).join('')}</ol>`;
  const asking = S.form?.kind === 'fault';
  const elder = `<section class="col elder" aria-label="长者视角"><header><p class="tag">长者手机</p><p class="date">${dateLine()}</p><h1>${esc(e.resident.label)}，${partOfDay()}</h1></header>
   <h2>今天吃什么</h2>${meals.length ? meals.map(m => `<div class="item"><p>${m[1]}</p><span class="big">${esc(m[2].split(' / ').slice(0, 3).join('、').replace(/（[^）]*）/g, ''))}</span></div>`).join('') : '<div class="item"><p>今天的菜单还没公布</p></div>'}
   <h2>最近的活动</h2>${acts.length ? acts.map(a => `<div class="item"><p>${+a.scheduled_at.slice(5, 7)}月${+a.scheduled_at.slice(8, 10)}日 ${a.scheduled_at.slice(11, 16)} · ${esc(a.location)}</p><span class="big">${esc(a.title)}</span>${a.signed_up ? '<p class="said">已报名，到时候会有人来接您</p>' : a.can_signup ? btn('我要参加', 'signup', a.id, 'b primary') : ''}</div>`).join('') : '<div class="item"><p>这几天没有安排活动</p></div>'}
   <h2>房间</h2>${shown.map(c => `<div class="item" data-repair="${esc(c.id)}"><span class="big">${esc(c.request)}</span>${steps(c)}</div>`).join('')}
   ${asking ? `<div class="item"><span class="big">是什么坏了？</span><div class="choices">${FAULTS.map(x => btn(x, 'fault', x)).join('')}</div><input type="text" id="f-text" maxlength="60" placeholder="或者自己说一句" aria-label="其他情况">${btn('告诉管家', 'fault', '', 'b primary')}${btn('不报了', 'form', 'x|fault', 'b')}</div>`
      : btn(shown.length ? '还有别的坏了' : '房间有东西坏了', 'form', 'x|fault', 'b outline')}
  </section>`;
  const cd = f.care_digest, b = f.billing;
  const repairs = (d.familyRepairs || []).filter(r => r.stage_key !== 'done' || r.date === today || String(r.closed_at).slice(0, 10) === today);
  const family = `<section class="col family" aria-label="家属视角"><header><p class="tag">家属手机 · ${esc(e.resident.guardian_name || '家属')}</p><h1>${esc(e.resident.label)}今天</h1></header>
   <h2>${cd.planned_total ? `今日照护 · 已完成 ${cd.completed_count} / ${cd.planned_total}` : '今日照护'}</h2>
   ${cd.completed_items.map(i => `<div class="item"><time>${hm(i.performed_at) || i.slot}</time><div><strong>${esc(i.title)}</strong><p class="ok">已完成</p></div></div>`).join('')}
   ${cd.deferred_items.map(i => `<div class="item" data-deferred><time>${i.slot}</time><div><strong>${esc(i.title)}</strong><p>${i.reason === '老人拒绝' ? '老人当时不太想做，已改期跟进，不会强行催促' : '当时未能完成，护理团队已记录并跟进'}</p></div></div>`).join('')}
   ${!cd.planned_total && !cd.completed_items.length && !cd.deferred_items.length ? `<p class="note" data-no-plan>${d.residents.find(r => r.id === e.resident.id)?.is_vitality ? '活力自理 · ' : ''}今日暂无护理计划</p>` : !cd.completed_items.length && !cd.deferred_items.length ? '<p class="note">今天的照护还没有开始记录。</p>' : ''}
   ${repairs.length ? `<h2>居室报修</h2>${repairs.map(r => `<div class="item" data-family-repair="${r.stage_key}"><time>${r.date.slice(5)}</time><div><strong>${r.label}</strong><p class="${r.stage_key === 'done' ? 'ok' : ''}">${r.stage_key === 'done' ? '已办结，并经另一位工作人员确认' : ['已登记，等待安排', '师傅正在处理', '已处理，正在验收'][r.step_index - 1]}</p></div></div>`).join('')}` : ''}
   ${f.closed_receipts.length ? `<h2>护士站回执</h2>${f.closed_receipts.slice(0, 2).map(r => `<div class="item"><time>${r.handled_at.slice(5, 10)}</time><div><strong>${esc(r.type)}</strong><p>${esc(r.summary)}</p></div></div>`).join('')}` : ''}
   ${f.verified_activities.length ? `<h2>参加过的活动</h2>${f.verified_activities.slice(0, 2).map(a => `<div class="item"><time>${a.scheduled_at.slice(5, 10)}</time><div><strong>${esc(a.title)}</strong><p>已现场签到</p></div></div>`).join('')}` : ''}
   <h2>${+b.period.slice(5)} 月费用（只含财务已核对的款项）</h2><dl class="bill"><div><dt>应付</dt><dd>${money(b.due)}</dd></div><div><dt>已核对到账</dt><dd>${money(b.confirmed_paid)}</dd></div><div><dt>待付</dt><dd>${money(b.outstanding)}</dd></div></dl>
   ${b.unverified_count ? `<p class="note">另有 ${b.unverified_count} 笔您申报的付款（${money(b.unverified_amount)}）财务正在核对，核对后才计入到账。</p>` : ''}
  </section>`;
  return `<div class="pick"><label for="res">正在预览</label><select id="res">${d.residents.map(r => `<option value="${esc(r.id)}" ${r.id === S.resident ? 'selected' : ''}>${esc(r.label)} · ${esc(r.bed)}</option>`).join('')}</select><span class="seg" role="group" aria-label="切换手机">${btn('长者', 'side', 'elder', '', `aria-pressed="${S.side === 'elder'}"`)}${btn('家属', 'side', 'family', '', `aria-pressed="${S.side === 'family'}"`)}</span></div><div class="duo" data-side="${S.side}">${elder}${family}</div>`;
}

function render() {
  if (!S.me) return;
  const keep = {}; let focus = '';
  const formKey = S.form ? `${S.form.id}|${S.form.kind}` : '';
  if (formKey === render.formKey) for (const el of document.querySelectorAll('#f-text,#f-type')) keep[el.id] = el.value;
  render.formKey = formKey;
  if (document.activeElement?.id) focus = document.activeElement.id;
  const body = S.view === 'manager' ? managerView() : S.view === 'home' ? homeView() : frontView();
  $('app').innerHTML = `${topBar()}<main class="page" data-view="${S.view}" data-rev="${S.rev}" data-user="${esc(S.me.username)}" data-rev="${S.rev}">${body}</main>${drawerHtml()}`;
  for (const id in keep) if ($(id)) $(id).value = keep[id];
  if (focus && $(focus)) $(focus).focus();
}
function renderLogin(error = '') {
  $('app').innerHTML = `<main class="login"><h1>栖云颐养</h1><form id="login"><label for="u">账号</label><input id="u" autocomplete="username" required><label for="p">密码</label><input id="p" type="password" autocomplete="current-password" required><button class="b primary">登录</button>${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}</form></main>`;
}

/* ---------- 事件 ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled) return;
  const a = b.dataset.act, arg = b.dataset.arg || '';
  if (a === 'form' || a === 'urge') { const [id, kind] = arg.split('|'); return ACT[a](id, kind); }
  if (a === 'reportRefer') return ACT.report(arg, true);
  ACT[a]?.(arg);
});
document.addEventListener('change', e => {
  if (e.target.id === 'res') { S.resident = e.target.value; localStorage.setItem('line.resident', S.resident); S.form = null; S.d.elder = null; render(); refresh(); }
});
document.addEventListener('submit', async e => {
  if (e.target.id !== 'login') return;
  e.preventDefault();
  try {
    const r = await api('/auth/login', 'POST', { username: $('u').value, password: $('p').value });
    S.me = r.user; S.csrf = r.csrf; await boot();
  } catch (err) { renderLogin(err.message); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && S.drawer) ACT.drawer();
  if (e.key === 'Enter' && e.target.id === 'f-text') { e.preventDefault(); e.target.closest('.panel,.item')?.querySelector('.b.primary')?.click(); }
});
setInterval(async () => {
  if (!S.me || S.busy || document.hidden) return;
  try {
    const epoch = S.epoch, r = await api('/line/urges');
    if (epoch === S.epoch && !S.busy && (r.revision !== S.rev || S.day !== now().slice(0, 10))) await refresh();
    else if (S.view !== 'home' && !S.form) render();
  } catch (e) { if (e.status === 401) boot(); }
}, POLL_MS);
boot().catch(e => { $('app').innerHTML = `<p class="boot">${esc(e.message)}</p>`; });
