const { invoke } = window.__TAURI__.core;
const { getCurrentWebview } = window.__TAURI__.webview;
const { WebviewWindow } = window.__TAURI__.webviewWindow;
const $ = id => document.getElementById(id);

// One place for the window state. The page renders from these fields only, so a
// slow reply cannot leave the controls half-updated: every change calls render().
const state = {
  root: null,        // chosen project root, as the backend canonicalised it
  name: '',
  tree: [],          // [{item, depth, open, kids, error}]
  selected: null,    // path of the file shown in the middle
  scanning: false,
  asking: false,
  hint: '',
  hintBad: false,
};

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

const DOC_SUFFIXES = ['doc', 'docx', 'docm', 'pdf', 'xls', 'xlsx', 'ppt', 'pptx'];
const isDoc = item => !item.dir && DOC_SUFFIXES.includes(item.suffix.slice(1));

// A PDF is drawn by the WebView's own reader, which a page may not embed. One
// separate window holds it, replaced on every open so the file is never stale.
window.__pdf_open = async (name, staged) => {
  const label = 'pdf';
  try {
    const existing = await WebviewWindow.getByLabel(label);
    if (existing) await existing.destroy();
    // The staged copy sits in the app's temp folder, which the asset protocol maps
    // to this host; the capability file allows that host for the `pdf` window.
    const url = 'http://asset.localhost/' + encodeURIComponent(staged);
    const win = new WebviewWindow(label, { url, title: name, width: 1100, height: 900 });
    win.once('tauri://error', e => setHint('无法打开 ' + name + '：' + e.payload, true));
    // Only the window that fails to come up reports its own error.
    await new Promise(resolve => {
      const done = () => resolve();
      win.once('tauri://created', done);
      win.once('tauri://error', done);
      setTimeout(done, 4000);
    });
    win.once('tauri://error', e => setHint('打开窗口出错：' + e.payload, true));
  } catch (e) {
    setHint('无法打开 ' + name + '：' + e, true);
  }
};

// Text preview: plain monospace, styled inside the injected document.
const RAW_DOC = '<!DOCTYPE html><style>body{font:13px/1.6 Consolas,monospace;white-space:pre-wrap;padding:16px;margin:0}</style><body></body>';

const fmt = size => {
  if (size == null) return '';
  if (size < 1024) return size + ' B';
  if (size < 1024 * 1024) return Math.round(size / 1024) + ' KB';
  return (size / 1024 / 1024).toFixed(1) + ' MB';
};

const errText = e => typeof e === 'string' ? e : JSON.stringify(e);

// ---------------------------------------------------------------- rendering

function setHint(text, bad = false) {
  state.hint = text;
  state.hintBad = bad;
  render();
}

function render() {
  $('projName').textContent = state.root ? state.name : '未打开项目';
  $('projPath').textContent = state.root ?? '';
  $('projPath').title = state.root ?? '';

  const busy = state.scanning || state.asking;
  $('scan').disabled = !state.root || busy;
  $('scan').textContent = state.scanning ? '扫描中…' : '生成审阅页面';
  $('stop').hidden = !busy;
  $('spinner').hidden = !busy;
  $('statusText').textContent = state.scanning ? '正在扫描项目' : state.asking ? 'agent 正在工作' : '';
  $('progress').hidden = !busy;

  $('hint').textContent = state.hint;
  $('hint').classList.toggle('bad', state.hintBad);
  $('hint').title = state.hint;

  $('send').disabled = state.asking || !state.root || !$('ask').value.trim();
  $('cancelAsk').hidden = !state.asking;
  $('note').textContent = state.asking
    ? 'agent 工作中，可点“停止”'
    : state.root ? '' : '先打开项目文件夹';
  $('pick').disabled = false;
}

// ---------------------------------------------------------------- tree

function flatten(nodes, depth = 0, out = []) {
  for (const node of nodes) {
    out.push({ node, depth });
    if (node.open && node.kids) flatten(node.kids, depth + 1, out);
  }
  return out;
}

function renderTree() {
  const box = $('list');
  box.textContent = '';
  if (!state.tree.length) {
    box.append(el('div', 'empty-tree', state.root
      ? '这个文件夹里没有可显示的子项。'
      : '点右上角“打开文件夹”，或把文件夹拖进窗口。'));
    return;
  }
  for (const { node, depth } of flatten(state.tree)) {
    const row = el('div', 'row' + (node.item.dir ? ' dir' : '') + (node.error ? ' err' : '') + (node.loading ? ' skeleton' : ''));
    row.classList.add('d' + Math.min(depth, 12));
    row.title = node.item.path;
    if (state.selected && state.selected === node.item.path) row.classList.add('sel');
    row.append(el('span', 'caret', node.item.dir ? (node.loading ? '…' : node.open ? '▾' : '▸') : ''));
    row.append(el('span', 'name', node.item.name));
    // Word, PDF and slides have no text to show; a ↪ says they open in their own
    // program, so the click does not look like it failed.
    const asDoc = isDoc(node.item);
    if (asDoc) row.append(el('span', 'open-in', '↪'));
    if (!node.item.dir) row.append(el('span', 'size', fmt(node.item.size)));
    row.onclick = () => node.item.dir ? toggle(node) : asDoc ? openDocument(node.item) : openFile(node.item);
    box.append(row);
  }
}

async function toggle(node) {
  if (node.loading) return;
  if (node.open) {
    node.open = false;
    renderTree();
    return;
  }
  node.loading = true;
  node.error = false;
  renderTree();
  try {
    node.kids = (await invoke('list_dir', { path: node.item.path })).map(item => ({ item }));
    node.open = true;
  } catch (e) {
    node.error = true;
    setHint(errText(e), true);
  }
  node.loading = false;
  renderTree();
}

function resetProject(loaded) {
  // A new project closes any scan and clears the middle pane: keeping the old page
  // under a new folder name would be worse than showing nothing.
  state.root = loaded.root;
  state.name = loaded.name;
  state.tree = loaded.children.map(item => ({ item }));
  state.selected = null;
  showPlaceholder('已打开 ' + loaded.name, '点“生成审阅页面”看版本脉络与对比，或点左侧文件查看文本。');
  renderTree();
  setHint('点“生成审阅页面”');
}

// ---------------------------------------------------------------- middle pane

function showPlaceholder(title, body) {
  const p = $('placeholder');
  p.hidden = false;
  p.querySelector('.card').innerHTML = '';
  const s = el('strong', '', title);
  p.querySelector('.card').append(s, document.createTextNode(body));
  $('preview').hidden = true;
  $('preview').removeAttribute('srcdoc');
}

async function openFile(item) {
  try {
    const text = await invoke('read_text', { path: item.path });
    state.selected = item.path;
    const p = $('preview');
    $('placeholder').hidden = true;
    p.hidden = false;
    // The preview keeps its CSS in the page so no inline style needs a CSP exception.
    p.srcdoc = RAW_DOC;
    p.onload = () => { p.contentDocument.body.textContent = text.content; };
    setHint(text.truncated
      ? `${text.name} · 只显示前 200 KB（原文件 ${fmt(text.size)}）`
      : `${text.name} · ${fmt(text.size)}`);
    renderTree();
  } catch (e) {
    setHint(errText(e), true);
  }
}

async function openDocument(item) {
  try {
    const opened = await invoke('open_document', { path: item.path });
    state.selected = item.path;
    if (opened.view) {
      // The PDF reader queue is the browser's own, which needs the file as a proper
      // document rather than the live page's iframe.
      window.__pdf_open(opened.name, opened.view);
      setHint(opened.name + ' · 已在独立窗口打开');
    } else {
      showPlaceholder('已交给系统程序打开', opened.name + ' 由这台机器上对应的程序打开；本窗口保持只读。');
      setHint(opened.name + ' · 已交给系统程序打开');
    }
    renderTree();
  } catch (e) {
    setHint(errText(e), true);
  }
}

async function buildReview() {
  if (!state.root || state.scanning) return;
  state.scanning = true;
  state.selected = null;
  setHint('正在扫描…');
  render();
  try {
    const page = await invoke('build_review', { preempt: true });
    const p = $('preview');
    $('placeholder').hidden = true;
    p.hidden = false;
    p.onload = null;
    p.srcdoc = page.html;
    setHint('已生成 · Ctrl+R 可重新扫描');
    renderTree();
  } catch (e) {
    setHint('扫描失败：' + errText(e), true);
  }
  state.scanning = false;
  render();
}

// ---------------------------------------------------------------- agent

async function refreshAgents() {
  try {
    const s = await invoke('agents');
    const sel = $('agent');
    sel.textContent = '';
    for (const a of s.agents) {
      const o = el('option', '', a.name + (a.available ? '' : '（未安装）'));
      o.value = a.name;
      o.disabled = !a.available;
      if (a.name === s.selected) o.selected = true;
      sel.append(o);
    }
    const chosen = s.agents.find(a => a.name === s.selected);
    $('agentDot').className = 'dot ' + (chosen && chosen.available ? 'ok' : 'bad');
    $('agentState').textContent = s.session ? '会话已建立' : chosen && chosen.available ? '未连接' : '缺 CLI';
  } catch (e) {
    $('agentState').textContent = '检查失败';
    $('agentDot').className = 'dot bad';
  }
}

function bubble(cls, text) {
  const b = el('div', 'msg ' + cls, text);
  $('messages').append(b);
  $('messages').scrollTop = 1e9;
  return b;
}

async function sendAsk() {
  const text = $('ask').value.trim();
  if (!text || !state.root || state.asking) return;
  $('ask').value = '';
  bubble('user', text);
  state.asking = true;
  render();
  try {
    const r = await invoke('ask', { text });
    if (r.ok) {
      const b = bubble('agent', r.text || '(没有文字回复)');
      if (r.tools && r.tools.length) {
        const box = el('div', 'tools');
        for (const t of r.tools) box.append(el('div', '', '· ' + t));
        b.append(box);
      }
    } else {
      bubble('err', '失败：' + r.error);
    }
  } catch (e) {
    bubble('err', '失败：' + errText(e));
  }
  state.asking = false;
  refreshAgents();
}

async function cancelAll() {
  await invoke('cancel_op').catch(() => {});
  state.scanning = false;
  state.asking = false;
  setHint('已取消');
  refreshAgents();
}

// ---------------------------------------------------------------- wiring

async function pickFolder() {
  const picked = await invoke('pick_folder');
  if (!picked) return;
  try {
    resetProject(await invoke('load_folder', { path: picked }));
  } catch (e) {
    setHint(errText(e), true);
  }
}

$('pick').onclick = pickFolder;
$('scan').onclick = buildReview;
$('stop').onclick = cancelAll;
$('refreshAgents').onclick = refreshAgents;
$('refreshTree').onclick = async () => {
  if (!state.root) return;
  try {
    resetProject(await invoke('load_folder', { path: state.root }));
  } catch (e) {
    setHint(errText(e), true);
  }
};
$('collapseAll').onclick = () => {
  for (const { node } of flatten(state.tree)) {
    node.open = false;
    node.kids = null;
  }
  renderTree();
};
$('agent').onchange = async e => {
  await invoke('select_agent', { name: e.target.value });
  refreshAgents();
};
$('send').onclick = sendAsk;
$('cancelAsk').onclick = cancelAll;
$('ask').oninput = render;
$('ask').onkeydown = e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
    e.preventDefault();
    sendAsk();
  }
};

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && (state.scanning || state.asking)) cancelAll();
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
    e.preventDefault();
    pickFolder();
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r') {
    e.preventDefault();
    buildReview();
  }
});

// The callback runs on the drag-drop thread, where calling invoke would wait on a
// message loop this thread never runs; hand the work back to the page thread.
getCurrentWebview().onDragDropEvent(event => {
  const drop = $('drop');
  if (event.payload.type === 'over') {
    drop.classList.add('over');
    return;
  }
  drop.classList.remove('over');
  if (event.payload.type !== 'drop' || !event.payload.paths.length) return;
  setTimeout(() => invoke('load_folder', { path: event.payload.paths[0] })
    .then(resetProject)
    .catch(e => setHint(errText(e), true)), 0);
});

async function boot() {
  render();
  refreshAgents();
  const initial = await invoke('initial_folder').catch(() => null);
  if (initial) resetProject(initial);
}

boot();
