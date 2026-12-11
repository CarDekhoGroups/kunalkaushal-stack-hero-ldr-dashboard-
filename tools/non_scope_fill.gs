/**
 * Hero Non-CPS (Non-Scope) retail sheet — auto-fill Zone / AO / Lead Categorisation / Source.
 *
 * Paste into the RETAIL spreadsheet (1ZWBlzxX-g2R5iCcrsGUWrqSvxIHcchFHtajDDPcFJgE):
 *   Extensions -> Apps Script -> new file -> paste -> Save -> reload the sheet.
 * Then use the menu "BikeDekho -> Fill Non-CPS Zone/AO/Source", or run setupDailyTrigger() once
 * to have it run by itself every morning.
 *
 * Rule (reverse-engineered from Kunal's filled rows, matches 7,580/7,580):
 *   Lead ID  ==  lead master opty_id
 *   Zone                 <- lead master "Region"
 *   AO                   <- lead master "AO"
 *   Lead Categorisation  <- lead master "Direct Push/ L1 Nurtured"
 *   Source               <- lead master "Medium"
 * Only BLANK cells are filled; existing values are never overwritten
 * (set REFRESH_LEAD_CATEGORISATION = true to also update categorisations that changed since).
 *
 * MONTHLY CHORE: when a new lead-master copy exists, add it to LEAD_MASTERS
 * (same ids as HERO_LEAD_MASTER_BY_MONTH in dashboard/index.html).
 */

var NS_TAB_GID = 1299063631;          // Non-scope retail tab
var LEAD_MASTER_TAB_GID = 1691488845; // Hero tab inside each monthly lead master
var LEAD_MASTERS = {                  // newest first (searched in this order)
  "Dec'2026": '1MdlYzXsJ1rAZ1PfVDNXE7n8IGaHQuoW25QHh3tq6XRc',
  "Nov'2026": '1WgyRvNW02UxCYyhQDLfaFa86RciciSeGXeQmBF7ymIg',
  "Oct'2026": '1tkvHOk6S3tdl1Mdzcfi1b5B8yeyIcWXtKs3jmiVroDM',
  "Sep'2026": '1d5XJGbZqvg0BIpOaUG0iX4OTqX7R_PkS64dBknVX8aI',
  "Aug'2026": '18oNdrfWNJjZkpBRe3dsoj8r-auOVeZyad9dbJ1lIMAo'
};
var REFRESH_LEAD_CATEGORISATION = false;

// NS column header -> lead master column header
var FIELDS = [
  { ns: 'Zone', lm: 'Region' },
  { ns: 'AO', lm: 'AO' },
  { ns: 'Lead Categorisation', lm: 'Direct Push/ L1 Nurtured' },
  { ns: 'Source', lm: 'Medium' }
];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('BikeDekho')
    .addItem('Upload client file (Hero Non-CPS)…', 'showClientUpload')
    .addItem('Fill Non-CPS Zone/AO/Source', 'fillNonScopeManual')
    .addToUi();
  try { hideNonCpsBackups_(SpreadsheetApp.getActiveSpreadsheet()); } catch (e) {}   // keep backup tabs out of the way
}

// Backup tabs ("Hero Non CPS retails backup …") are kept for undo but hidden, so the tab bar stays clean.
// They stay in the file: right-click the tab bar -> "Hidden sheets" (or View -> Hidden sheets) to open one.
function hideNonCpsBackups_(ss) {
  var n = 0;
  ss.getSheets().forEach(function (s) {
    if (/^Hero Non CPS retails.*\bbackup\b/i.test(s.getName()) && !s.isSheetHidden()) { s.hideSheet(); n++; }
  });
  return n;
}

function setupDailyTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'fillNonScope') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('fillNonScope').timeBased().everyDays(1).atHour(9).create();
}

function norm_(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim(); }

function sheetByGid_(ss, gid) {
  var sh = ss.getSheets().filter(function (s) { return s.getSheetId() === gid; })[0];
  if (!sh) throw new Error('Tab gid ' + gid + ' not found in ' + ss.getName());
  return sh;
}

function colIndex_(header, name) {
  var n = norm_(name);
  for (var i = 0; i < header.length; i++) if (norm_(header[i]) === n) return i;
  return -1;
}

var NOT_FOUND_COLOUR = '#ea9999'; // light red: rows whose Lead ID is in no lead master

// Menu run: preview -> confirm -> backup tab -> fill. Daily trigger runs fillNonScope() (no prompt, no backup).
function fillNonScopeManual() { fillNonScope(true); }

function fillNonScope(manual) {
  manual = manual === true;
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return report_('Another fill is already running — try again in a minute.');
  try { fillNonScope_(manual); } finally { lock.releaseLock(); }
}

function fillNonScope_(manual) {
  var ss = SpreadsheetApp.getActiveSpreadsheet() ||
           SpreadsheetApp.openById('1ZWBlzxX-g2R5iCcrsGUWrqSvxIHcchFHtajDDPcFJgE');
  var sh = sheetByGid_(ss, NS_TAB_GID);
  var values = sh.getDataRange().getValues();

  // Header row: first row (of the first 10) containing "Lead ID" (the tab starts with an empty row).
  var hRow = -1;
  for (var r = 0; r < Math.min(10, values.length); r++) {
    if (colIndex_(values[r], 'Lead ID') >= 0) { hRow = r; break; }
  }
  if (hRow < 0) throw new Error('"Lead ID" header not found in the non-scope tab.');
  var header = values[hRow];
  var idCol = colIndex_(header, 'Lead ID');
  var cols = FIELDS.map(function (f) {
    var c = colIndex_(header, f.ns);
    if (c < 0) throw new Error('Column "' + f.ns + '" not found in the non-scope tab.');
    return c;
  });
  var catField = 2;

  // Rows that need something.
  var needed = {}, todo = [];
  for (var i = hRow + 1; i < values.length; i++) {
    var id = String(values[i][idCol]).trim();
    if (!id) continue;
    var miss = cols.some(function (c, k) {
      return values[i][c] === '' || (REFRESH_LEAD_CATEGORISATION && k === catField);
    });
    if (miss) { todo.push(i); needed[id] = null; }
  }
  var remaining = Object.keys(needed).length;
  if (!remaining) return report_('Nothing to fill — every row already has Zone/AO/Lead Categorisation/Source.');

  // Look the ids up in the lead masters, newest first, stopping once all are found.
  // Uses the Sheets CSV query endpoint for just the 5 needed columns (SpreadsheetApp.openById on
  // these 30-50 MB files takes minutes and runs into the 6-minute script limit).
  var months = Object.keys(LEAD_MASTERS);
  var allRows = fetchLeadMasterColumns_(months); // per month: rows of [opty_id, Region, AO, Cat, Medium]
  months.some(function (month, mi) {
    var rows = allRows[mi];
    for (var j = 0; j < rows.length; j++) {
      var oid = String(rows[j][0]).trim();
      if (oid in needed && needed[oid] === null) {
        needed[oid] = rows[j].slice(1);
        if (--remaining === 0) return true;
      }
    }
    return false;
  });

  // Plan first (count), so a manual run can show a preview before touching anything.
  var toWrite = 0, notFoundRows = [];
  todo.forEach(function (i) {
    var hit = needed[String(values[i][idCol]).trim()];
    if (!hit) { notFoundRows.push(i); return; }
    cols.forEach(function (c, k) {
      var cur = values[i][c];
      if (hit[k] !== '' && (cur === '' || (REFRESH_LEAD_CATEGORISATION && k === catField && cur !== hit[k]))) toWrite++;
    });
  });
  if (manual) {
    var ui = SpreadsheetApp.getUi();
    var ok = ui.alert('Non-CPS fill — preview',
      'Will fill ' + toWrite + ' empty cells in ' + (todo.length - notFoundRows.length) + ' rows ' +
      '(Zone / AO / Lead Categorisation / Source only; nothing is overwritten or deleted).\n' +
      'Will highlight ' + notFoundRows.length + ' rows in red (Lead ID not in any lead master).\n\n' +
      'A backup copy of the tab is made first. Continue?', ui.ButtonSet.YES_NO);
    if (ok !== ui.Button.YES) return report_('Cancelled — nothing changed.');
    var backup = sh.copyTo(ss);
    backup.setName(sh.getName() + ' backup ' +
      Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm'));
    ss.setActiveSheet(sh);
    hideNonCpsBackups_(ss);
  }

  // Write only the cells that change, grouped into contiguous runs per column.
  var filled = 0, notFound = [];
  cols.forEach(function (c, k) {
    var run = [], runStart = -1;
    function flush() {
      if (run.length) sh.getRange(runStart + 1, c + 1, run.length, 1).setValues(run);
      run = []; runStart = -1;
    }
    todo.forEach(function (i) {
      var hit = needed[String(values[i][idCol]).trim()];
      var cur = values[i][c];
      var write = hit && hit[k] !== '' && (cur === '' || (REFRESH_LEAD_CATEGORISATION && k === catField && cur !== hit[k]));
      if (!write) { flush(); return; }
      if (runStart >= 0 && i !== runStart + run.length) flush();
      if (runStart < 0) runStart = i;
      run.push([hit[k]]);
      filled++;
    });
    flush();
  });
  // Highlight not-found rows (background colour only; cell values untouched).
  var width = header.length;
  notFoundRows.forEach(function (i) {
    sh.getRange(i + 1, 1, 1, width).setBackground(NOT_FOUND_COLOUR);
    notFound.push('row ' + (i + 1) + ': ' + String(values[i][idCol]).trim());
  });
  SpreadsheetApp.flush();

  report_('Filled ' + filled + ' cells across ' + (todo.length - notFound.length) + ' rows.\n' +
          (notFound.length ? notFound.length + ' rows highlighted red — Lead ID not in any lead master ' +
            '(left blank; the dashboard also cannot count these):\n' + notFound.slice(0, 30).join('\n') : ''));
}

function colLetter_(i) { // 0-based index -> A, B, ..., Z, AA, ...
  var s = '';
  for (var n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s;
  return s;
}

// For each month (in order) returns rows of [opty_id, <FIELDS lm columns...>] from its Hero tab.
// All months are fetched in parallel (UrlFetchApp.fetchAll): ~1 minute instead of ~3.
function fetchLeadMasterColumns_(months) {
  var token = ScriptApp.getOAuthToken();
  function req(month, q) {
    return { url: 'https://docs.google.com/spreadsheets/d/' + LEAD_MASTERS[month] +
                  '/gviz/tq?tqx=out:csv&headers=1&gid=' + LEAD_MASTER_TAB_GID + '&tq=' + encodeURIComponent(q),
             headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
  }
  function parse(res, month) {
    if (res.getResponseCode() !== 200) throw new Error('Lead master ' + month + ': HTTP ' + res.getResponseCode());
    return Utilities.parseCsv(res.getContentText());
  }
  var want = ['opty_id'].concat(FIELDS.map(function (f) { return f.lm; }));
  var heads = UrlFetchApp.fetchAll(months.map(function (m) { return req(m, 'select * limit 1'); }));
  var queries = months.map(function (month, i) {
    var header = parse(heads[i], month)[0];
    var letters = want.map(function (name) {
      var c = colIndex_(header, name);
      if (c < 0) throw new Error('Column "' + name + '" missing in lead master ' + month);
      return colLetter_(c);
    });
    return req(month, 'select ' + letters.join(','));
  });
  var bodies = UrlFetchApp.fetchAll(queries);
  return months.map(function (month, i) {
    var rows = parse(bodies[i], month);
    if (norm_(rows[0][0]) !== 'opty_id') throw new Error('Unexpected header in lead master ' + month + ': ' + rows[0]);
    return rows.slice(1); // drop header row
  });
}

function report_(msg) {
  Logger.log(msg);
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { /* running from a trigger: no UI */ }
}
