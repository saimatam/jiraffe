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
// builder = { match: 'all'|'any' (between groups), groups: [{ match, rows: [{field, op, value}] }], advanced }
// Filters saved before groups existed ({ match, rows }) open as a single group.
const start = INPUT.filter || {};
const builder = start.builder || {};
const MAX_GROUPS = 5, MAX_CONDITIONS = 20;
let groups = builder.groups && builder.groups.length ? builder.groups
  : builder.rows && builder.rows.length ? [{ match: builder.match === 'any' ? 'any' : 'all', rows: builder.rows }]
  : start.jql ? [] : [{ match: 'all', rows: [{ field: 'assignee', op: 'is', value: 'currentUser()' }] }];
let matchAll = builder.groups ? builder.match !== 'any' : true;
let advanced = !!builder.advanced || (!!start.jql && !builder.rows && !builder.groups);
const isNew = !INPUT.filter;
const newRow = () => ({ field: 'statusCategory', op: 'is not', value: 'Done' });
const conditionCount = () => groups.reduce((n, g) => n + g.rows.length, 0);

function quote(v) { return `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`; }
function condition(r) {
  const f = field(r.field);
  if (r.op === 'is empty') return `${f.jql} is EMPTY`;
  if (!r.value) return null;
  const v = f.kind === 'date' || /\(\)$/.test(r.value) ? r.value : quote(r.value);
  return `${f.jql} ${OP_JQL[r.op] || '='} ${v}`;
}
// Each group's conditions are joined by its own AND/OR and wrapped in parentheses when
// there is more than one group; the groups are then joined by the top-level AND/OR.
function buildJql() {
  const parts = [];
  for (const g of groups) {
    const c = g.rows.map(condition).filter(Boolean);
    if (!c.length) continue;
    parts.push(c.join(g.match === 'any' ? ' OR ' : ' AND '));
  }
  if (parts.length === 1) return parts[0];
  return parts.map((p) => `(${p})`).join(matchAll ? ' AND ' : ' OR ');
}

// ---- window ------------------------------------------------------------------------------
// The editor is the accessory view of a standard alert: alert.runModal handles activation
// and event delivery reliably (a hand-made modal window received no clicks under osascript).
const W = 700, H = 440, ROW_H = 32, SCROLL_Y = 126, SCROLL_H = H - 84 - SCROLL_Y;
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const alert = $.NSAlert.alloc.init;
alert.messageText = isNew ? 'New Jiraffe filter' : 'Edit Jiraffe filter';
alert.informativeText = 'Get notified when issues start matching these conditions. Each group is wrapped in parentheses.';
const ic = INPUT.icon ? $.NSImage.alloc.initWithContentsOfFile(INPUT.icon) : null;
if (ic && !ic.isNil()) alert.icon = ic;
alert.addButtonWithTitle('Save');
alert.addButtonWithTitle('Cancel');
if (!isNew) alert.addButtonWithTitle('Delete');
const content = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));

let result = { action: 'cancel' };
// Control tags: g*1000 + r*10 + part for condition rows (part 1 field, 2 operator, 3 value,
// 4 remove); g*1000 + 990 + part for group controls (1 match, 2 remove group, 3 add condition).
const T_ADD_GROUP = 900001, T_ADVANCED = 900004, T_MATCH = 900005;
let rowViews = []; // rowViews[g][r] = { field, op, value, isText }
let groupViews = []; // groupViews[g] = { match }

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

label('Notify me about issues matching', 20, H - 68, 210, false);
const matchPop = popup(['all of these groups', 'any of these groups'], matchAll ? 0 : 1, 230, H - 72, 200, T_MATCH);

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


// ---- groups and conditions (inside the scroll view) --------------------------------------
function readRows() {
  rowViews.forEach((gv, g) => gv.forEach((v, r) => {
    if (v.value && v.isText && groups[g] && groups[g].rows[r]) groups[g].rows[r].value = v.value.stringValue.js;
  }));
}

function renderRows(scrollTo) {
  doc.subviews.js.forEach((v) => v.removeFromSuperview);
  rowViews = []; groupViews = [];
  const DW = W - 50;
  let y = 8, focusY = 0;
  const on = !advanced;
  groups.forEach((g, gi) => {
    const box = $.NSBox.alloc.initWithFrame($.NSMakeRect(4, y, DW - 8, 0));
    box.boxType = $.NSBoxCustom; box.cornerRadius = 8; box.borderWidth = 1;
    box.borderColor = $.NSColor.separatorColor; box.fillColor = $.NSColor.clearColor;
    box.titlePosition = $.NSNoTitle;
    doc.addSubview(box);
    const top = y;
    y += 6;
    label(`Group ${gi + 1}: match`, 14, y + 4, 120, true, doc);
    const m = popup(['all of these conditions', 'any of these conditions'], g.match === 'any' ? 1 : 0, 134, y, 210, gi * 1000 + 991, doc);
    m.enabled = on;
    if (groups.length > 1) { const rg = button('Remove group', DW - 140, y - 3, 124, gi * 1000 + 992, doc); rg.enabled = on; }
    groupViews.push({ match: m });
    y += ROW_H;
    const gv = [];
    g.rows.forEach((r, ri) => {
      const f = field(r.field), base = gi * 1000 + ri * 10;
      const fieldPop = popup(FIELDS.map((x) => x.label), FIELDS.indexOf(f), 14, y, 146, base + 1, doc);
      if (!f.ops.includes(r.op)) r.op = f.ops[0];
      const opPop = popup(f.ops, f.ops.indexOf(r.op), 164, y, 110, base + 2, doc);
      let value = null, isText = false;
      if (r.op !== 'is empty') {
        if (f.kind === 'text') {
          value = textField(r.value || '', 278, y + 1, 300, 24, base + 3, doc);
          value.placeholderString = f.id === 'text' ? 'words to search for' : 'label';
          isText = true;
        } else {
          const opts = options(f);
          let idx = opts.findIndex((o) => o.value === r.value);
          if (idx < 0) { idx = 0; r.value = opts[0] ? opts[0].value : ''; }
          value = popup(opts.map((o) => o.label), idx, 278, y, 300, base + 3, doc);
        }
      }
      const remove = button('−', 584, y - 3, 40, base + 4, doc);
      [fieldPop, opPop, value, remove].forEach((c) => { if (c) c.enabled = on; });
      gv.push({ field: fieldPop, op: opPop, value, isText });
      y += ROW_H;
    });
    rowViews.push(gv);
    const add = button('+ Condition', 10, y - 2, 120, gi * 1000 + 993, doc);
    add.enabled = on && conditionCount() < MAX_CONDITIONS;
    y += ROW_H + 4;
    box.frame = $.NSMakeRect(4, top, DW - 8, y - top - 4);
    if (scrollTo === gi) focusY = y;
    y += 6;
  });
  const ag = button('+ Add group', 4, y, 130, T_ADD_GROUP, doc);
  ag.enabled = on && groups.length < MAX_GROUPS && conditionCount() < MAX_CONDITIONS;
  y += ROW_H + 8;
  doc.frame = $.NSMakeRect(0, 0, DW, Math.max(y, SCROLL_H));
  if (scrollTo === 'end') focusY = y;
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
  if (tag === T_ADD_GROUP) { groups.push({ match: 'all', rows: [newRow()] }); renderRows('end'); return; }
  if (tag === T_MATCH) { matchAll = matchPop.indexOfSelectedItem === 0; refreshPreview(); return; }
  if (tag === T_ADVANCED) {
    advanced = advCheck.state === $.NSControlStateValueOn;
    jqlField.editable = advanced;
    if (!advanced) jqlField.stringValue = buildJql();
    renderRows();
    return;
  }
  const gi = Math.floor(tag / 1000), rest = tag % 1000, g = groups[gi];
  if (!g) return;
  if (rest >= 990) {
    const part = rest - 990;
    if (part === 1) { g.match = groupViews[gi].match.indexOfSelectedItem === 1 ? 'any' : 'all'; refreshPreview(); }
    else if (part === 2) { groups.splice(gi, 1); renderRows(); }
    else if (part === 3 && conditionCount() < MAX_CONDITIONS) { g.rows.push(newRow()); renderRows(gi); }
    return;
  }
  const ri = Math.floor(rest / 10), part = rest % 10, r = g.rows[ri], v = (rowViews[gi] || [])[ri];
  if (!r || !v) return;
  if (part === 1) {
    r.field = FIELDS[v.field.indexOfSelectedItem].id; r.op = field(r.field).ops[0]; r.value = '';
    renderRows();
  } else if (part === 2) {
    const wasEmpty = r.op === 'is empty';
    r.op = field(r.field).ops[v.op.indexOfSelectedItem];
    if (wasEmpty !== (r.op === 'is empty')) renderRows(); else refreshPreview();
  } else if (part === 3 && !v.isText) {
    const opts = options(field(r.field));
    r.value = (opts[v.value.indexOfSelectedItem] || {}).value || '';
    refreshPreview();
  } else if (part === 4) {
    g.rows.splice(ri, 1);
    if (!g.rows.length && groups.length > 1) groups.splice(gi, 1);
    renderRows();
  }
}

function saveResult() {
  readRows();
  const name = nameField.stringValue.js.trim();
  const jql = advanced ? jqlField.stringValue.js.trim() : buildJql();
  const filter = { name, jql, builder: { match: matchAll ? 'all' : 'any', groups, advanced } };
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
