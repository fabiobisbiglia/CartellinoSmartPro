'use strict';

importScripts('./xlsx.full.min.js');

var MAX_IMPORT_BYTES = 20 * 1024 * 1024;
var MAX_IMPORT_ROWS = 150000;
var MAX_ZIP_ENTRIES = 1024;
var MAX_ZIP_EXPANDED_BYTES = 48 * 1024 * 1024;
var MAX_ZIP_ENTRY_BYTES = 32 * 1024 * 1024;

function u16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) | (bytes[offset + 3] * 16777216)) >>> 0;
}

function validateZip(buffer) {
  var bytes = new Uint8Array(buffer);
  var min = Math.max(0, bytes.length - 22 - 65535);
  var end = bytes.length - 22;
  while (end >= min && u32(bytes, end) !== 0x06054b50) end--;
  if (end < min || end + 22 > bytes.length) throw new Error('XLSX ZIP non valido.');

  var disk = u16(bytes, end + 4);
  var centralDisk = u16(bytes, end + 6);
  var diskEntries = u16(bytes, end + 8);
  var entryCount = u16(bytes, end + 10);
  var centralSize = u32(bytes, end + 12);
  var centralOffset = u32(bytes, end + 16);
  var commentLength = u16(bytes, end + 20);
  if (end + 22 + commentLength > bytes.length || disk || centralDisk ||
      diskEntries !== entryCount || entryCount === 0xffff ||
      centralSize === 0xffffffff || centralOffset === 0xffffffff ||
      entryCount > MAX_ZIP_ENTRIES || centralOffset + centralSize > end) {
    throw new Error('Struttura XLSX non valida o non supportata.');
  }

  var cursor = centralOffset;
  var centralEnd = centralOffset + centralSize;
  var totalExpanded = 0;
  for (var i = 0; i < entryCount; i++) {
    if (cursor + 46 > centralEnd || u32(bytes, cursor) !== 0x02014b50) {
      throw new Error('Indice XLSX non valido.');
    }
    var flags = u16(bytes, cursor + 8);
    var method = u16(bytes, cursor + 10);
    var compressedSize = u32(bytes, cursor + 20);
    var expandedSize = u32(bytes, cursor + 24);
    var nameLength = u16(bytes, cursor + 28);
    var extraLength = u16(bytes, cursor + 30);
    var fileCommentLength = u16(bytes, cursor + 32);
    var next = cursor + 46 + nameLength + extraLength + fileCommentLength;
    if (!nameLength || next > centralEnd || (flags & 1) ||
        (method !== 0 && method !== 8) || compressedSize === 0xffffffff ||
        expandedSize === 0xffffffff || u32(bytes, cursor + 42) === 0xffffffff ||
        expandedSize > MAX_ZIP_ENTRY_BYTES ||
        totalExpanded + expandedSize > MAX_ZIP_EXPANDED_BYTES) {
      throw new Error('File XLSX cifrato, non valido o troppo grande dopo la decompressione.');
    }
    totalExpanded += expandedSize;
    cursor = next;
  }
  if (cursor > centralEnd) throw new Error('Indice XLSX non valido.');
}

self.onmessage = function (event) {
  try {
    var data = event.data || {};
    var buffer = data.buffer;
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > MAX_IMPORT_BYTES) {
      throw new Error('File non valido o oltre il limite di 20 MB.');
    }
    validateZip(buffer);

    var workbook = XLSX.read(buffer, {
      type: 'array',
      sheetRows: MAX_IMPORT_ROWS + 1
    });
    var sheetNames = workbook.SheetNames || [];
    var sheetName = sheetNames.indexOf('LISTA_MATERIALI_STOCK') >= 0
      ? 'LISTA_MATERIALI_STOCK'
      : sheetNames[0];
    if (!sheetName || !workbook.Sheets[sheetName]) {
      throw new Error('Il file non contiene un foglio leggibile.');
    }

    var rows = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], {
      header: 1,
      raw: false
    });
    if (!Array.isArray(rows) || rows.length > MAX_IMPORT_ROWS) {
      throw new Error('Il foglio supera il limite di 150.000 righe.');
    }

    self.postMessage({ ok: true, rows: rows, sheet: sheetName });
  } catch (error) {
    self.postMessage({
      ok: false,
      error: 'File Excel non valido, non supportato o oltre i limiti di importazione.'
    });
  }
};
