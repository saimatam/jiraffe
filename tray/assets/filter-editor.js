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
const start = INPUT.filter || {};
const builder = start.builder || {};
let rows = (builder.rows && builder.rows.length) ? builder.rows
  : (start.jql ? [] : [{ field: 'assignee', op: 'is', value: 'currentUser()' }]);
let matchAll = builder.match !== 'any';
let advanced = !!builder.advanced || (!!start.jql && !builder.rows);
const isNew = !INPUT.filter;

function quote(v) { return `"${String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`; }
function condition(r) {
  const f = field(r.field);
  if (r.op === 'is empty') return `${f.jql} is EMPTY`;
  if (!r.value) return null;
  const v = f.kind === 'date' || /\(\)$/.test(r.value) ? r.value : quote(r.value);
  return `${f.jql} ${OP_JQL[r.op] || '='} ${v}`;
}
function buildJql() {
  return rows.map(condition).filter(Boolean).join(matchAll ? ' AND ' : ' OR ');
}

// ---- window ------------------------------------------------------------------------------
// The editor is the accessory view of a standard alert: alert.runModal handles activation
// and event delivery reliably (a hand-made modal window received no clicks under osascript).
const W = 700, H = 440, ROW_H = 32, MAX_ROWS = 6, ROWS_TOP = 320;
const app = $.NSApplication.sharedApplication;
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
const alert = $.NSAlert.alloc.init;
alert.messageText = isNew ? 'New Jiraffe filter' : 'Edit Jiraffe filter';
alert.informativeText = 'Get notified when issues start matching these conditions.';
const ic = INPUT.icon ? $.NSImage.alloc.initWithContentsOfFile(INPUT.icon) : null;
if (ic && !ic.isNil()) alert.icon = ic;
alert.addButtonWithTitle('Save');
alert.addButtonWithTitle('Cancel');
if (!isNew) alert.addButtonWithTitle('Delete');
const content = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, W, H));

let result = { action: 'cancel' };
let rowViews = [];

ObjC.registerSubclass({
  name: 'JiraffeFilterTarget',
  methods: {
    'act:': { types: ['void', ['id']], implementation: (sender) => onAction(Number(sender.tag)) },
    'tick:': { types: ['void', ['id']], implementation: () => refreshPreview() },
  },
});
const target = $.JiraffeFilterTarget.alloc.init;

function label(text, x, y, w, bold) {
  const l = $.NSTextField.labelWithString(text);
  l.frame = $.NSMakeRect(x, y, w, 20);
  if (bold) l.font = $.NSFont.boldSystemFontOfSize(13);
  content.addSubview(l);
  return l;
}
function popup(titles, selected, x, y, w, tag) {
  const p = $.NSPopUpButton.alloc.initWithFramePullsDown($.NSMakeRect(x, y, w, 26), false);
  titles.forEach((t) => p.addItemWithTitle(t));
  p.selectItemAtIndex(Math.max(0, selected));
  p.target = target; p.action = 'act:'; p.tag = tag;
  content.addSubview(p);
  return p;
}
function button(title, x, y, w, tag, key) {
  const b = $.NSButton.alloc.initWithFrame($.NSMakeRect(x, y, w, 32));
  b.title = title; b.bezelStyle = $.NSBezelStyleRounded;
  b.target = target; b.action = 'act:'; b.tag = tag;
  if (key) b.keyEquivalent = key;
  content.addSubview(b);
  return b;
}
function textField(value, x, y, w, h, tag) {
  const t = $.NSTextField.alloc.initWithFrame($.NSMakeRect(x, y, w, h));
  t.stringValue = value || '';
  if (tag !== undefined) { t.target = target; t.action = 'act:'; t.tag = tag; }
  content.addSubview(t);
  return t;
}

label('Name', 20, H - 32, 60, true);
const nameField = textField(start.name || '', 90, H - 34, W - 110, 24);
nameField.placeholderString = 'For example: Bugs in my sprint';

label('Notify me about issues matching', 20, H - 68, 210, false);
const matchPop = popup(['all of these conditions', 'any of these conditions'], matchAll ? 0 : 1, 230, H - 72, 220, 905);

const addBtn = button('+ Add condition', 16, 118, 150, 900);

label('JQL', 20, 92, 40, true);
const advCheck = $.NSButton.alloc.initWithFrame($.NSMakeRect(70, 90, 300, 24));
advCheck.setButtonType($.NSButtonTypeSwitch);
advCheck.title = 'Edit the JQL directly';
advCheck.state = advanced ? $.NSControlStateValueOn : $.NSControlStateValueOff;
advCheck.target = target; advCheck.action = 'act:'; advCheck.tag = 904;
content.addSubview(advCheck);
const jqlField = textField(advanced ? (start.jql || '') : buildJql(), 20, 36, W - 40, 50);
jqlField.cell.wraps = true;
jqlField.cell.scrollable = false;
jqlField.font = $.NSFont.userFixedPitchFontOfSize(12);

const errorLabel = label(INPUT.error || '', 20, 8, W - 40, false);
errorLabel.textColor = $.NSColor.systemRedColor;
errorLabel.lineBreakMode = $.NSLineBreakByTruncatingTail;
errorLabel.toolTip = INPUT.error || '';


// ---- rows --------------------------------------------------------------------------------
function readRows() {
  rowViews.forEach((v, i) => {
    if (v.value && v.isText) rows[i].value = v.value.stringValue.js;
  });
}

function renderRows() {
  rowViews.forEach((v) => [v.field, v.op, v.value, v.remove].forEach((c) => c && c.removeFromSuperview));
  rowViews = [];
  rows.forEach((r, i) => {
    const y = ROWS_TOP - i * ROW_H;
    const f = field(r.field);
    const fieldPop = popup(FIELDS.map((x) => x.label), FIELDS.indexOf(f), 20, y, 150, i * 10 + 1);
    if (!f.ops.includes(r.op)) r.op = f.ops[0];
    const opPop = popup(f.ops, f.ops.indexOf(r.op), 176, y, 120, i * 10 + 2);
    let value = null, isText = false;
    if (r.op !== 'is empty') {
      if (f.kind === 'text') {
        value = textField(r.value || '', 302, y + 1, 330, 24, i * 10 + 3);
        value.placeholderString = f.id === 'text' ? 'words to search for' : 'label';
        isText = true;
      } else {
        const opts = options(f);
        let idx = opts.findIndex((o) => o.value === r.value);
        if (idx < 0) { idx = 0; r.value = opts[0] ? opts[0].value : ''; }
        value = popup(opts.map((o) => o.label), idx, 302, y, 330, i * 10 + 3);
      }
    }
    const remove = button('−', 640, y - 3, 40, i * 10 + 4);
    [fieldPop, opPop, value, remove].forEach((c) => { if (c) c.enabled = !advanced; });
    rowViews.push({ field: fieldPop, op: opPop, value, remove, isText });
  });
  addBtn.enabled = !advanced && rows.length < MAX_ROWS;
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
  if (tag < 900) {
    const i = Math.floor(tag / 10), part = tag % 10, r = rows[i], v = rowViews[i];
    if (!r) return;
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
      rows.splice(i, 1); renderRows();
    }
    return;
  }
  switch (tag) {
    case 900: rows.push({ field: 'statusCategory', op: 'is not', value: 'Done' }); renderRows(); break;
    case 905: matchAll = matchPop.indexOfSelectedItem === 0; refreshPreview(); break;
    case 904:
      advanced = advCheck.state === $.NSControlStateValueOn;
      jqlField.editable = advanced;
      if (!advanced) jqlField.stringValue = buildJql();
      renderRows();
      break;
  }
}

function saveResult() {
  readRows();
  const name = nameField.stringValue.js.trim();
  const jql = advanced ? jqlField.stringValue.js.trim() : buildJql();
  const filter = { name, jql, builder: { match: matchAll ? 'all' : 'any', rows, advanced } };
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
