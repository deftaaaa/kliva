// Kliva waitlist: menerima POST dari form di website/index.html dan menyimpannya ke Google Sheet ini.
// Pasang lewat Extensions > Apps Script di Google Sheet, lalu Deploy sebagai Web app (lihat README.md).

// Isi dengan ID Google Sheet kalau script ini berdiri sendiri (bukan dari Extensions > Apps Script).
// ID ada di URL Sheet: docs.google.com/spreadsheets/d/<ID>/edit. Kosong = pakai Sheet tempat script ini terpasang.
const SHEET_ID = "";
const SHEET_NAME = "Waitlist";
const HEADERS = ["Waktu", "Form", "Nama", "Kontak", "Tipe (buyer)", "Kebutuhan (buyer)", "Link musik (artist)", "Hak (artist)", "Halaman"];
const FIELDS = ["form", "nama", "kontak", "tipe", "butuh", "link", "hak", "page"];
const MAX_LEN = 500;

function doPost(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.website) return json_({ ok: true }); // honeypot: bot mengisi field tersembunyi, diam-diam diabaikan
    if (p.form !== "buyer" && p.form !== "artist") return json_({ ok: false, error: "bad form" });
    if (!clean_(p.nama) || !clean_(p.kontak)) return json_({ ok: false, error: "missing fields" });

    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const sheet = sheet_();
      sheet.appendRow([new Date()].concat(FIELDS.map(k => clean_(p[k]))));
    } finally {
      lock.releaseLock();
    }
    return json_({ ok: true });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: "server error" });
  }
}

function sheet_() {
  const ss = SHEET_ID ? SpreadsheetApp.openById(SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) {
    sh = ss.insertSheet(SHEET_NAME);
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
  }
  return sh;
}

// Potong teks panjang dan cegah formula injection (isi yang diawali = + - @ dibaca sebagai teks).
function clean_(v) {
  let s = String(v == null ? "" : v).trim().slice(0, MAX_LEN);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
