// Jiraffe filter editor: a native macOS window (Cocoa through JavaScript for Automation).
// The tray prepends `const INPUT = {...};` with: meta (drop-down values), filter (or null),
// error (message from the last save attempt) and icon. Prints the result as JSON.
ObjC.import('Cocoa');

const DATE_OPTS = [
  ['now', 'now()'], ['start of today', 'startOfDay()'], ['1 day ago', '-1d'], ['3 days ago', '-3d'],
  ['1 week ago', '-1w'], ['2 weeks ago', '-2w'], ['in 1 day', '1d'], ['in 2 days', '2d'], ['in 1 week', '1w'],
];
const CATEGORY = [{ label: 'To Do', value: 'To Do' }, { label: 'In Progress', value: 'In Progress' }, { label: 'Done', value: 'Done' }];
const FIELDS = [
  { id: 'project', label: 'Project', jql: 'project', kind: 'list', list: 'project', ops: ['is', 'is not'] },
  { id: 'status', label: 'Status', jql: 'status', kind: 'list', list: 'status', ops: ['is', 'is not'] },
  { id: 'statusCategory', label: 'Status category', jql: 'statusCategory', kind: 'list', fixed: CATEGORY, ops: ['is', 'is not'] },
  { id: 'priority', label: 'Priority', jql: 'priority', kind: 'list', list: 'priority', ops: ['is', 'is not'] },
  { id: 'issuetype', label: 'Issue type', jql: 'issuetype', kind: 'list', list: 'issuetype', ops: ['is', 'is not'] },
  { id: 'assignee', label: 'Assignee', jql: 'assignee', kind: 'list', list: 'user', ops: ['is', 'is not', 'is empty'] },
  { id: 'reporter', label: 'Reporter', jql: 'reporter', kind: 'list', list: 'user', ops: ['is', 'is not'] },
  { id: 'duedate', label: 'Due date', jql: 'duedate', kind: 'date', ops: ['is before', 'is after', 'is empty'] },
  { id: 'created', label: 'Created', jql: 'created', kind: 'date', ops: ['is after', 'is before'] },
  { id: 'updated', label: 'Updated', jql: 'updated', kind: 'date', ops: ['is after', 'is before'] },
  { id: 'labels', label: 'Label', jql: 'labels', kind: 'text', ops: ['is', 'is not'] },
  { id: 'text', label: 'Text', jql: 'text', kind: 'text', ops: ['contains'] },
];
const OP_JQL = { 'is': '=', 'is not': '!=', 'is before': '<', 'is after': '>', 'contains': '~' };
const field = (id) => FIELDS.find((f) => f.id === id) || FIELDS[0];
const options = (f) => f.kind === 'date' ? DATE_OPTS.map(([label, value]) => ({ label, value }))
  : f.fixed || (INPUT.meta[f.list] || []);

// ---- state -------------------------------------------------------------------------------
// builder = { tree, advanced }. tree is a group: { type: 'group', match: 'all'|'any', children },
// where each child is a condition { type: 'cond', field, op, value } or another group.
// Older formats ({ match, rows } and { match, groups }) are converted when opened.
const start = INPUT.filter || {};
const builder = start.builder || {};
const MAX_DEPTH = 3, MAX_CONDITIONS = 20;
const cond = (r) => ({ type: 'cond', field: r.field, op: r.op, value: r.value });
const newCond = () => ({ type: 'cond', field: 'statusCategory', op: 'is not', value: 'Done' });
const grp = (match, children) => ({ type: 'group', match: match === 'any' ? 'any' : 'all', children });
let tree = builder.tree
  || (builder.groups ? grp(builder.match, builder.groups.map((g) => grp(g.match, (g.rows || []).map(cond))))
  : builder.rows ? grp(builder.match, builder.rows.map(cond))
  : grp('all', start.jql ? [] : [{ type: 'cond', field: 'assignee', op: 'is', value: 'currentUser()' }]));
let advanced = !!builder.advanced || (!!start.jql && !builder.rows && !builder.groups && !builder.tree);
const isNew = !INPUT.filter;
const countConds = (n) => n.type === 'cond' ? 1 : n.children.reduce((a, c) => a + countConds(c), 0);

function quote(v) { return `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`; }
function condition(r) {
  const f = field(r.field);
  if (r.op === 'is empty') return `${f.jql} is EMPTY`;
  if (!r.value) return null;
  const v = f.kind === 'date' || /\(\)$/.test(r.value) ? r.value : quote(r.value);
  return `${f.jql} ${OP_JQL[r.op] || '='} ${v}`;
}
// A group joins its parts with its own AND/OR; nested groups with more than one part are
// wrapped in parentheses, so the JQL follows the tree exactly.
function jqlOf(node, isRoot) {
  const parts = node.children.map((c) => (c.type === 'cond' ? condition(c) : jqlOf(c, false))).filter(Boolean);
  if (!parts.length) return null;
  const s = parts.join(node.match === 'any' ? ' OR ' : ' AND ');
  return !isRoot && parts.length > 1 ? `(${s})` : s;
}
function buildJql() { return jqlOf(tree, true) || ''; }

// ---- window ------------------------------------------------------------------------------
// The editor is the accessory view of a standard alert: alert.runModal handles activation
// and event delivery reliably (a hand-made modal window received no clicks under osascript).
const W = 720, H = 460, ROW_H = 32, SCROLL_Y = 126, SCROLL_H = H - 50 - SCROLL_Y, INDENT = 22;
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const alert = $.NSAlert.alloc.init;
alert.messageText = isNew ? 'New Jiraffe filter' : 'Edit Jiraffe filter';
alert.informativeText = 'Get notified when issues start matching these conditions. Groups can hold conditions and other groups; each group is wrapped in parentheses.';
const ic = INPUT.icon ? $.NSImage.alloc.initWithContentsOfFile(INPUT.icon) : null;
if (ic && !ic.isNil()) alert.icon = ic;
alert.addButtonWithTitle('Save');
alert.addButtonWithTitle('Cancel');
if (!isNew) alert.addButtonWithTitle('Delete');
const content = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));

let result = { action: 'cancel' };
// Every control in the tree gets a tag = its index in `controls`, rebuilt on each render;
// an entry says which node it belongs to and what it does.
const T_ADVANCED = 900004;
let controls = [];
const reg = (entry) => controls.push(entry) - 1;

// A top-down (flipped) view for the scrolling list of groups and conditions.
ObjC.registerSubclass({
  name: 'JiraffeFlippedView', superclass: 'NSView',
  methods: { 'isFlipped': { types: ['bool', []], implementation: () => true } },
});
ObjC.registerSubclass({
  name: 'JiraffeFilterTarget',
  methods: {
    'act:': { types: ['void', ['id']], implementation: (sender) => onAction(Number(sender.tag)) },
    'tick:': { types: ['void', ['id']], implementation: () => refreshPreview() },
  },
});
const target = $.JiraffeFilterTarget.alloc.init;

function label(text, x, y, w, bold, parent = content) {
  const l = $.NSTextField.labelWithString(text);
  l.frame = $.NSMakeRect(x, y, w, 20);
  if (bold) l.font = $.NSFont.boldSystemFontOfSize(13);
  parent.addSubview(l);
  return l;
}
function popup(titles, selected, x, y, w, tag, parent = content) {
  const p = $.NSPopUpButton.alloc.initWithFramePullsDown($.NSMakeRect(x, y, w, 26), false);
  titles.forEach((t) => p.addItemWithTitle(t));
  p.selectItemAtIndex(Math.max(0, selected));
  p.target = target; p.action = 'act:'; p.tag = tag;
  parent.addSubview(p);
  return p;
}
function button(title, x, y, w, tag, parent = content) {
  const b = $.NSButton.alloc.initWithFrame($.NSMakeRect(x, y, w, 32));
  b.title = title; b.bezelStyle = $.NSBezelStyleRounded;
  b.target = target; b.action = 'act:'; b.tag = tag;
  parent.addSubview(b);
  return b;
}
function textField(value, x, y, w, h, tag, parent = content) {
  const t = $.NSTextField.alloc.initWithFrame($.NSMakeRect(x, y, w, h));
  t.stringValue = value || '';
  if (tag !== undefined) { t.target = target; t.action = 'act:'; t.tag = tag; }
  parent.addSubview(t);
  return t;
}

label('Name', 20, H - 32, 60, true);
const nameField = textField(start.name || '', 90, H - 34, W - 110, 24);
nameField.placeholderString = 'For example: Bugs in my sprint';


const scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(16, SCROLL_Y, W - 32, SCROLL_H));
scroll.hasVerticalScroller = true;
scroll.autohidesScrollers = false;
scroll.borderType = $.NSBezelBorder;
scroll.drawsBackground = false;
const doc = $.JiraffeFlippedView.alloc.initWithFrame($.NSMakeRect(0, 0, W - 50, SCROLL_H));
scroll.documentView = doc;
content.addSubview(scroll);


label('JQL', 20, 92, 40, true);
const advCheck = $.NSButton.alloc.initWithFrame($.NSMakeRect(70, 90, 300, 24));
advCheck.setButtonType($.NSButtonTypeSwitch);
advCheck.title = 'Edit the JQL directly';
advCheck.state = advanced ? $.NSControlStateValueOn : $.NSControlStateValueOff;
advCheck.target = target; advCheck.action = 'act:'; advCheck.tag = T_ADVANCED;
content.addSubview(advCheck);
const jqlField = textField(advanced ? (start.jql || '') : buildJql(), 20, 36, W - 40, 50);
jqlField.cell.wraps = true;
jqlField.cell.scrollable = false;
jqlField.font = $.NSFont.userFixedPitchFontOfSize(12);

const errorLabel = label(INPUT.error || '', 20, 8, W - 40, false);
errorLabel.textColor = $.NSColor.systemRedColor;
errorLabel.lineBreakMode = $.NSLineBreakByTruncatingTail;
errorLabel.toolTip = INPUT.error || '';


// ---- the condition tree (inside the scroll view) ------------------------------------------
function readRows() {
  controls.forEach((c) => { if (c.part === 'value' && c.isText) c.node.value = c.view.stringValue.js; });
}

function renderRows(focus) {
  doc.subviews.js.forEach((v) => v.removeFromSuperview);
  controls = [];
  const DW = W - 50, on = !advanced, total = countConds(tree);
  let y = 6, focusY = 0;

  function drawGroup(g, parent, depth) {
    const x = 4 + depth * INDENT, w = DW - x - 4;
    const box = $.NSBox.alloc.initWithFrame($.NSMakeRect(x, y, w, 0));
    box.boxType = $.NSBoxCustom; box.cornerRadius = 8; box.borderWidth = 1;
    box.borderColor = $.NSColor.separatorColor;
    box.fillColor = depth % 2 ? $.NSColor.colorWithWhiteAlpha(0.5, 0.06) : $.NSColor.clearColor;
    box.titlePosition = $.NSNoTitle;
    doc.addSubview(box);
    const top = y;
    y += 6;
    const cx = x + 8;
    label(depth === 0 ? 'Match' : 'Group: match', cx, y + 4, depth === 0 ? 50 : 96, true, doc);
    const mx = cx + (depth === 0 ? 52 : 98);
    const m = popup(['all of the following', 'any of the following'], g.match === 'any' ? 1 : 0, mx, y, 180, 0, doc);
    m.tag = reg({ node: g, part: 'match', view: m }); m.enabled = on;
    let bx = x + w - 8;
    if (parent) {
      bx -= 80; const rm = button('Remove', bx, y - 3, 80, reg({ node: g, parent, part: 'remove' }), doc); rm.enabled = on;
    }
    if (depth < MAX_DEPTH) {
      bx -= 90; const ag = button('+ Group', bx, y - 3, 90, reg({ node: g, part: 'addGroup' }), doc);
      ag.enabled = on && total < MAX_CONDITIONS;
    }
    bx -= 110; const ac = button('+ Condition', bx, y - 3, 110, reg({ node: g, part: 'addCond' }), doc);
    ac.enabled = on && total < MAX_CONDITIONS;
    y += ROW_H + 2;
    g.children.forEach((c) => {
      if (c.type === 'group') { drawGroup(c, g, depth + 1); return; }
      const f = field(c.field), rx = cx, valueW = Math.max(110, w - 16 - 140 - 104 - 52);
      const fp = popup(FIELDS.map((q) => q.label), FIELDS.indexOf(f), rx, y, 136, 0, doc);
      fp.tag = reg({ node: c, part: 'field', view: fp });
      if (!f.ops.includes(c.op)) c.op = f.ops[0];
      const op = popup(f.ops, f.ops.indexOf(c.op), rx + 140, y, 100, 0, doc);
      op.tag = reg({ node: c, part: 'op', view: op });
      let value = null;
      if (c.op !== 'is empty') {
        if (f.kind === 'text') {
          value = textField(c.value || '', rx + 244, y + 1, valueW, 24, undefined, doc);
          value.placeholderString = f.id === 'text' ? 'words to search for' : 'label';
          value.target = target; value.action = 'act:';
          value.tag = reg({ node: c, part: 'value', view: value, isText: true });
        } else {
          const opts = options(f);
          let idx = opts.findIndex((o) => o.value === c.value);
          if (idx < 0) { idx = 0; c.value = opts[0] ? opts[0].value : ''; }
          value = popup(opts.map((o) => o.label), idx, rx + 244, y, valueW, 0, doc);
          value.tag = reg({ node: c, part: 'value', view: value });
        }
      }
      const rm = button('−', rx + 248 + valueW, y - 3, 40, reg({ node: c, parent: g, part: 'remove' }), doc);
      [fp, op, value, rm].forEach((q) => { if (q) q.enabled = on; });
      y += ROW_H;
    });
    if (!g.children.length) { label('Empty group: add a condition or a group.', cx, y + 2, 300, false, doc); y += 26; }
    y += 6;
    box.frame = $.NSMakeRect(x, top, w, y - top);
    if (focus === g) focusY = y;
    y += 6;
  }

  drawGroup(tree, null, 0);
  doc.frame = $.NSMakeRect(0, 0, DW, Math.max(y, SCROLL_H));
  if (focusY) doc.scrollRectToVisible($.NSMakeRect(0, Math.max(0, focusY - 40), 10, 40));
  refreshPreview();
}

function refreshPreview() {
  if (advanced) return;
  readRows();
  const j = buildJql();
  if (jqlField.stringValue.js !== j) jqlField.stringValue = j;
}

function onAction(tag) {
  readRows();
  if (tag === T_ADVANCED) {
    advanced = advCheck.state === $.NSControlStateValueOn;
    jqlField.editable = advanced;
    if (!advanced) jqlField.stringValue = buildJql();
    renderRows();
    return;
  }
  const c = controls[tag];
  if (!c) return;
  const n = c.node, total = countConds(tree);
  switch (c.part) {
    case 'match': n.match = c.view.indexOfSelectedItem === 1 ? 'any' : 'all'; refreshPreview(); break;
    case 'addCond': if (total < MAX_CONDITIONS) { n.children.push(newCond()); renderRows(n); } break;
    case 'addGroup': if (total < MAX_CONDITIONS) { const g = grp('any', [newCond()]); n.children.push(g); renderRows(g); } break;
    case 'remove': c.parent.children.splice(c.parent.children.indexOf(n), 1); renderRows(); break;
    case 'field': n.field = FIELDS[c.view.indexOfSelectedItem].id; n.op = field(n.field).ops[0]; n.value = ''; renderRows(); break;
    case 'op': {
      const wasEmpty = n.op === 'is empty';
      n.op = field(n.field).ops[c.view.indexOfSelectedItem];
      if (wasEmpty !== (n.op === 'is empty')) renderRows(); else refreshPreview();
      break;
    }
    case 'value':
      if (!c.isText) { const opts = options(field(n.field)); n.value = (opts[c.view.indexOfSelectedItem] || {}).value || ''; }
      refreshPreview();
      break;
  }
}

function saveResult() {
  readRows();
  const name = nameField.stringValue.js.trim();
  const jql = advanced ? jqlField.stringValue.js.trim() : buildJql();
  const filter = { name, jql, builder: { tree, advanced } };
  if (!name) return { action: 'invalid', error: 'Give the filter a name.', ...filter };
  if (!jql) return { action: 'invalid', error: 'Add at least one condition.', ...filter };
  return { action: 'save', ...filter };
}

jqlField.editable = advanced;
renderRows();
const timer = $.NSTimer.timerWithTimeIntervalTargetSelectorUserInfoRepeats(0.4, target, 'tick:', null, true);
$.NSRunLoop.currentRunLoop.addTimerForMode(timer, $.NSModalPanelRunLoopMode);
alert.accessoryView = content;
alert.window.level = $.NSFloatingWindowLevel;
app.activateIgnoringOtherApps(true);
const answer = alert.runModal;
timer.invalidate;
if (answer == $.NSAlertFirstButtonReturn) result = saveResult();
else if (answer == $.NSAlertThirdButtonReturn) result = { action: 'delete' };
JSON.stringify(result);
