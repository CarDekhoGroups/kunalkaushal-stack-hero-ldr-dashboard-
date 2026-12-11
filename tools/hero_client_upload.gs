/**
 * Hero Non-CPS retails — one-step refresh from the client's file.
 *
 * Replaces Kunal's manual SOP (paste into the Kunal data sheet -> Hero Tools fill -> copy -> paste ->
 * delete Source LeadId column -> check columns). Lives in the same Apps Script project as
 * non_scope_fill.gs (it reuses LEAD_MASTERS / fetchLeadMasterColumns_ / colIndex_ / norm_ from there).
 *
 * Menu: BikeDekho -> Upload client file (Hero Non-CPS)…
 *   1. Pick the client's export (e.g. "Records Present 20373.xlsx"; all Hero invoices, cumulative).
 *      The file is read in the browser; only the rows whose Invoiced Model is in NON_CPS_MODELS are sent.
 *   2. Preview: rows now vs after, added / removed, per invoice month. Warns if the file looks partial.
 *   3. Apply: backup tab -> clear data rows -> write the new rows with
 *        Zone <- Region, AO <- AO, Lead Categorisation <- "Direct Push/ L1 Nurtured", Source <- Medium
 *        (lead master joined on Lead ID = opty_id; IDs trimmed, trailing ".0" removed, uppercased),
 *        CPS Model = "Non CPS", Invoiced Model copied, Invoice month / Lead month = "Mmm YYYY" text.
 *      Rows whose Lead ID is in no lead master are highlighted red (the dashboard can't count them).
 * The whole tab is rewritten from the client file (the client re-issues and removes old invoices),
 * so this is a replace, not an append.
 */

var NON_CPS_MODELS = [ // Invoiced Model values that count as Non-CPS (from the user, 2026-12-08)
  'SPLENDOR +', 'HF DELUXE', 'SPLENDOR+ XTEC 2.0', 'SPLENDOR+ XTEC', 'SPLENDOR+ FLEX',
  'H-D X440 T', 'HARLEY X440', 'HF DELUXE FLEX', 'HF 100', 'MAVRICK 440'
];
var CLIENT_ALIASES = { 'area office': 'enquiry area office' }; // tab header -> client header
var TEXT_COLUMNS = ['Invoice Date', 'Invoice month', 'Lead month']; // kept as plain text
var SHRINK_WARN = 0.9; // warn if the new tab would have < 90% of today's rows

function showClientUpload() {
  var t = HtmlService.createTemplateFromFile('hero_client_upload_dialog');
  t.models = JSON.stringify(NON_CPS_MODELS);
  SpreadsheetApp.getUi().showModalDialog(
    t.evaluate().setWidth(620).setHeight(520), 'Hero Non-CPS — upload client file');
}

function cleanId_(s) {
  s = String(s == null ? '' : s).trim();
  if (/\.0$/.test(s)) s = s.slice(0, -2);
  return s.toUpperCase();
}

function nsTab_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = sheetByGid_(ss, NS_TAB_GID);
  var values = sh.getDataRange().getValues();
  var hRow = -1;
  for (var r = 0; r < Math.min(10, values.length); r++) {
    if (colIndex_(values[r], 'Lead ID') >= 0) { hRow = r; break; }
  }
  if (hRow < 0) throw new Error('"Lead ID" header not found in the Non-CPS tab.');
  var header = values[hRow];
  var last = header.length;
  while (last > 0 && String(header[last - 1]).trim() === '') last--;
  return { ss: ss, sh: sh, values: values, hRow: hRow, header: header.slice(0, last) };
}

// payload: { header: [client header..., '__invMonth', '__leadMonth'], rows: [[...strings]], fileRows, fileName }
function rowKey_(id, inv) { return cleanId_(id) + '|' + String(inv || '').trim(); }

function previewClientUpload(payload) {
  var t = nsTab_();
  var h = t.header, ch = payload.header;
  var cId = colIndex_(ch, 'Lead ID'), cInv = colIndex_(ch, 'Invoice Number'), cIm = ch.indexOf('__invMonth');
  var tId = colIndex_(h, 'Lead ID'), tInv = colIndex_(h, 'Invoice Number'), tIm = colIndex_(h, 'Invoice month');
  var cur = {}, curMonths = {}, curN = 0;
  for (var i = t.hRow + 1; i < t.values.length; i++) {
    var r = t.values[i];
    if (!String(r[tId]).trim()) continue;
    curN++;
    cur[rowKey_(r[tId], r[tInv])] = 1;
    var m = String(r[tIm]).trim(); curMonths[m] = (curMonths[m] || 0) + 1;
  }
  var neu = {}, newMonths = {}, added = 0;
  payload.rows.forEach(function (r) {
    var k = rowKey_(r[cId], r[cInv]);
    neu[k] = 1;
    if (!cur[k]) added++;
    var m = r[cIm]; newMonths[m] = (newMonths[m] || 0) + 1;
  });
  var removed = Object.keys(cur).filter(function (k) { return !neu[k]; }).length;
  var months = Object.keys(curMonths).concat(Object.keys(newMonths))
    .filter(function (m, i, a) { return m && a.indexOf(m) === i; })
    .sort(function (a, b) { return monthNum_(a) - monthNum_(b); });
  var warnings = [];
  if (payload.rows.length < curN * SHRINK_WARN)
    warnings.push('The new tab would have ' + payload.rows.length + ' rows vs ' + curN + ' today (more than 10% fewer). Is this the full cumulative file?');
  months.forEach(function (m) {
    if ((curMonths[m] || 0) > 20 && !newMonths[m]) warnings.push(m + ' has ' + curMonths[m] + ' rows today but none in the file.');
  });
  return {
    fileName: payload.fileName, fileRows: payload.fileRows, kept: payload.rows.length,
    current: curN, added: added, removed: removed,
    months: months.map(function (m) { return [m, curMonths[m] || 0, newMonths[m] || 0]; }),
    warnings: warnings
  };
}

function monthNum_(s) {
  var M = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
  var p = String(s).trim().split(/\s+/);
  return (parseInt(p[1], 10) || 0) * 12 + M.indexOf(String(p[0]).toLowerCase().slice(0, 3));
}

function applyClientUpload(payload) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('Another run is in progress — try again in a minute.');
  try { return applyClientUpload_(payload); } finally { lock.releaseLock(); }
}

function applyClientUpload_(payload) {
  var t = nsTab_(), sh = t.sh, h = t.header, ch = payload.header;
  var cIdx = function (name) { return colIndex_(ch, name); };
  var cId = cIdx('Lead ID'), cModel = cIdx('Invoiced Model');
  var cIm = ch.indexOf('__invMonth'), cLm = ch.indexOf('__leadMonth');

  // Lead master join (same rule as non_scope_fill.gs), keys cleaned like Kunal's script.
  var months = Object.keys(LEAD_MASTERS);
  var all = fetchLeadMasterColumns_(months), join = {};
  all.forEach(function (rows) {
    rows.forEach(function (r) { var k = cleanId_(r[0]); if (k && !(k in join)) join[k] = r.slice(1); });
  });

  // Build each tab column from the client file or the derived rules. "Invoiced Model" appears twice
  // (client column and derived column) — both are the client's Invoiced Model.
  var derived = { 'zone': 0, 'ao': 1, 'lead categorisation': 2, 'source': 3 };
  var plan = h.map(function (name) {
    var n = norm_(name);
    if (n === 'cps model') return { fixed: 'Non CPS' };
    if (n === 'invoice month') return { col: cIm };
    if (n === 'lead month') return { col: cLm };
    if (n in derived && cIdx(name) < 0) return { lm: derived[n] };
    var c = cIdx(CLIENT_ALIASES[n] || name);
    if (c < 0) c = cIdx(name);
    if (c < 0) throw new Error('Tab column "' + name + '" not found in the client file.');
    return { col: c };
  });

  var out = [], missing = [];
  payload.rows.forEach(function (r, i) {
    var hit = join[cleanId_(r[cId])];
    if (!hit) missing.push(i);
    out.push(plan.map(function (p) {
      if (p.fixed) return p.fixed;
      if (p.lm !== undefined) return hit ? hit[p.lm] : '';
      var v = r[p.col]; return v == null ? '' : v;
    }));
  });
  if (!out.length) throw new Error('No Non-CPS rows in the file — nothing written.');

  // Backup, clear, write.
  var ss = t.ss;
  var backup = sh.copyTo(ss);
  backup.setName(sh.getName() + ' backup ' +
    Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm'));
  ss.setActiveSheet(sh);
  hideNonCpsBackups_(ss);   // non_scope_fill.gs: backups are kept but hidden

  var first = t.hRow + 2, width = h.length;
  var need = first - 1 + out.length;
  if (sh.getMaxRows() < need) sh.insertRowsAfter(sh.getMaxRows(), need - sh.getMaxRows());
  var oldRows = Math.max(sh.getMaxRows() - first + 1, 1);
  sh.getRange(first, 1, oldRows, width).clearContent().setBackground(null);
  TEXT_COLUMNS.forEach(function (name) {
    h.forEach(function (hn, c) {
      if (norm_(hn) === norm_(name)) sh.getRange(first, c + 1, oldRows, 1).setNumberFormat('@');
    });
  });
  sh.getRange(first, 1, out.length, width).setValues(out);
  missing.forEach(function (i) { sh.getRange(first + i, 1, 1, width).setBackground(NOT_FOUND_COLOUR); });
  SpreadsheetApp.flush();

  var byMonth = {};
  payload.rows.forEach(function (r) { byMonth[r[cIm]] = (byMonth[r[cIm]] || 0) + 1; });
  Logger.log('Client upload %s: wrote %s rows, %s not in any lead master: %s', payload.fileName, out.length,
    missing.length, missing.slice(0, 50).map(function (i) { return payload.rows[i][cId]; }).join(', '));
  return { written: out.length, notFound: missing.length, backup: backup.getName(), byMonth: byMonth };
}
