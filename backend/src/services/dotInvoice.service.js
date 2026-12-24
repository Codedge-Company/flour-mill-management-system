// src/services/dotInvoice.service.js
// Invoice for the Epson LQ-310 (dot matrix, tractor-feed paper).
// Each page is drawn as a black & white picture at 180 dpi, so Sinhala item names
// print correctly (text mode ESC/P cannot do Sinhala). Windows prints the picture
// through System.Drawing.PrintDocument (PowerShell). Preview works on any OS.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');
const logger = require('../utils/logger');

// ── Company details (same as the receipts) ──────────────────────────────────
const COMPANY = {
  name: 'Matheesha Flour Mill',
  lines: ['North Central Province, Sri Lanka'],
  phones: '+94-779337369 / +94-729997369',
  email: 'matheeshaflourmill@gmail.com',
};

// ── Constants ───────────────────────────────────────────────────────────────
const DPI = 180;
const PX_PER_MM = DPI / 25.4;
const mm = (v) => Math.round(v * PX_PER_MM);
const pt = (v) => Math.round((v / 72) * DPI * 10) / 10;       // font size in px from points

const PRESETS = {
  full: { widthMm: 241, heightMm: 279, label: 'Full page 9.5" x 11"' },
  half: { widthMm: 241, heightMm: 140, label: 'Half page 9.5" x 5.5"' },
};
const SIDE_MARGIN_MM = 14;      // clear space on both sides (tractor holes)
// The LQ-310 is an 80-column printer: it can only print about 203 mm (8") across, even on 9.5" paper.
// Everything is laid out inside this width so the right side is never cut off.
const PRINT_WIDTH_MM = 188;
const TOP_MARGIN_MM = 10;
const BOTTOM_MARGIN_MM = 10;
const THRESHOLD = 170;          // grey -> black/white cut-off (higher = darker print)

// ── Fonts ───────────────────────────────────────────────────────────────────
const FONT_DIR = path.join(__dirname, '../assets/fonts');
let fontsReady = false;
function ensureFonts() {
  if (fontsReady) return;
  const reg = (file, fam) => {
    const p = path.join(FONT_DIR, file);
    if (!fs.existsSync(p)) throw new Error(`Font file missing: ${p}`);
    GlobalFonts.registerFromPath(p, fam);
  };
  reg('NotoSansLatin-Regular.ttf', 'DM Latin');
  reg('NotoSansLatin-Bold.ttf', 'DM Latin Bold');
  reg('NotoSansSinhala-Regular.ttf', 'DM Sinhala');
  reg('NotoSansSinhala-Bold.ttf', 'DM Sinhala Bold');
  fontsReady = true;
}
const font = (size, bold) =>
  bold ? `${pt(size)}px "DM Latin Bold", "DM Sinhala Bold"` : `${pt(size)}px "DM Latin", "DM Sinhala"`;

// ── Helpers ─────────────────────────────────────────────────────────────────
const fmt = (v) => Number(v ?? 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (v) => {
  const n = Number(v ?? 0);
  return Number.isInteger(n) ? String(n) : n.toLocaleString('en-LK', { maximumFractionDigits: 2 });
};
const colomboParts = (d) => {
  const dt = new Date(d || Date.now());
  const date = dt.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Colombo' });
  const time = dt.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Colombo' });
  return { date, time };
};

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function below1000(n) {
  let s = '';
  if (n >= 100) { s += `${ONES[Math.floor(n / 100)]} Hundred`; n %= 100; if (n) s += ' '; }
  if (n >= 20) { s += TENS[Math.floor(n / 10)]; n %= 10; if (n) s += ` ${ONES[n]}`; }
  else if (n > 0) s += ONES[n];
  return s;
}
function numberToWords(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  const units = [[1e9, 'Billion'], [1e6, 'Million'], [1e3, 'Thousand']];
  for (const [v, name] of units) {
    if (n >= v) { parts.push(`${below1000(Math.floor(n / v))} ${name}`); n %= v; }
  }
  if (n > 0) parts.push(below1000(n));
  return parts.join(' ');
}
function amountInWords(amount) {
  const cents = Math.round(Number(amount || 0) * 100);
  const rupees = Math.floor(cents / 100);
  const c = cents % 100;
  let s = `Rupees ${numberToWords(rupees)}`;
  if (c) s += ` and ${numberToWords(c)} Cents`;
  return `${s} Only`;
}

function resolvePaper(opts = {}) {
  const p = opts.paper || {};
  let w; let h;
  if (p.preset && PRESETS[p.preset]) { w = PRESETS[p.preset].widthMm; h = PRESETS[p.preset].heightMm; }
  else { w = Number(p.widthMm); h = Number(p.heightMm); }
  if (!Number.isFinite(w) || !Number.isFinite(h)) { w = PRESETS.full.widthMm; h = PRESETS.full.heightMm; }
  w = Math.min(400, Math.max(100, w));
  h = Math.min(600, Math.max(50, h));
  const clampOff = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.min(30, Math.max(-30, n)) : 0; };
  return { widthMm: w, heightMm: h, offsetXmm: clampOff(opts.offsetXmm), offsetYmm: clampOff(opts.offsetYmm) };
}

// Text that is cut with "…" when it is wider than maxW
function fit(ctx, text, maxW) {
  let t = String(text ?? '');
  if (ctx.measureText(t).width <= maxW) return t;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}
// Word wrap, returns lines
function wrap(ctx, text, maxW) {
  const words = String(text ?? '').split(/\s+/).filter(Boolean);
  const lines = []; let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxW || !cur) cur = test; else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

// Black & white only: every pixel becomes 0 or 255, then PNG
function toBlackWhitePng(canvas) {
  const ctx = canvas.getContext('2d');
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const lum = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
    const v = lum < THRESHOLD ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toBuffer('image/png');
}

function newPage(paper) {
  const W = mm(paper.widthMm); const H = mm(paper.heightMm);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';
  ctx.textBaseline = 'alphabetic';
  // mm offsets move everything on the page (right / down are positive)
  ctx.translate(mm(paper.offsetXmm), mm(paper.offsetYmm));
  return { canvas, ctx, W, H };
}

const line = (ctx, x1, y1, x2, y2, w = 2) => {
  ctx.lineWidth = w; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
};
const text = (ctx, s, x, y, o = {}) => {
  ctx.font = font(o.size || 10, o.bold);
  ctx.textAlign = o.align || 'left';
  ctx.fillText(String(s), x, y);
};

// ── Invoice layout ──────────────────────────────────────────────────────────
function buildInvoiceModel(sale, customer, options) {
  const isImmediate = ['CASH', 'CARD', 'BANK'].includes(sale.payment_method);
  const isPaid = isImmediate || sale.payment_status === 'PAID';
  const total = Number(sale.total_revenue ?? 0);
  const advance = Number(sale.advance_amount ?? 0);
  const rows = (sale.items || []).map((it) => {
    const pack = it.pack_type_id;
    const obj = pack && typeof pack === 'object';
    const name = obj ? String(pack.pack_name) : 'Item';
    const weightKg = obj && pack.weight_kg != null ? Number(pack.weight_kg) : null;
    const weight = obj && pack.weight_kg != null ? Number(pack.weight_kg) * Number(it.qty || 0) : 0;
    return { name, weightKg, qty: Number(it.qty ?? 0), rate: Number(it.unit_price_sold ?? 0), amount: Number(it.line_revenue ?? 0), weight };
  });
  const dt = colomboParts(sale.sale_datetime);
  return {
    saleNo: sale.sale_no,
    date: dt.date,
    time: dt.time,
    customerName: customer?.name || 'N/A',
    customerPhone: customer?.phone || '',
    customerAddress: (customer?.address || '').trim(),
    method: sale.payment_method === 'CREDIT' ? 'Credit' : (sale.payment_method || 'Cash').charAt(0) + (sale.payment_method || 'CASH').slice(1).toLowerCase(),
    isPaid,
    total,
    discount: Number(sale.discount ?? 0),
    advance,
    paidNow: isPaid ? total : Math.min(total, advance),
    balanceDue: isPaid ? 0 : Math.max(0, total - advance),
    outstanding: Number(options.outstandingBalance ?? 0),
    salesperson: sale.created_by_user_id?.full_name || sale.created_by_user_id?.username || '',
    rows,
    totalWeight: rows.reduce((s, r) => s + r.weight, 0),
  };
}

const ROW_H = 7.4;               // mm
const TABLE_HEAD_H = 7.5;
const FIRST_HEADER_H = 58;       // top of the page down to the table (mm)
const NEXT_HEADER_H = 16;
const CONT_H = 6;
const TOTALS_H = 40;             // totals block under the table (mm)
const SIGN_H = 14;               // signature lines at the bottom of the last page (mm)
const footerHeight = () => TOTALS_H + SIGN_H;

// Logo is stored as a data URL in SystemConfig; loaded once per render
async function loadLogoImage() {
  try {
    const dataUrl = await getLogo();
    if (!dataUrl) return null;
    return await loadImage(dataUrl);
  } catch (e) { logger.error(`Dot matrix logo load failed: ${e.message}`); return null; }
}

function drawLogo(ctx, img, x, y, maxW, maxH) {
  const r = Math.min(maxW / img.width, maxH / img.height);
  const w = Math.round(img.width * r); const h = Math.round(img.height * r);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(img, x, y, w, h);
  return w;
}

function headerFirst(ctx, m, pageNo, pageCount, L, R, logo) {
  const top = mm(TOP_MARGIN_MM);
  // logo + company (left)
  let cx = L;
  if (logo) cx = L + drawLogo(ctx, logo, L, top, mm(34), mm(22)) + mm(4);
  text(ctx, COMPANY.name, cx, top + pt(17), { size: 17, bold: true });
  let ly = top + pt(17) + mm(5);
  [...COMPANY.lines, COMPANY.phones, COMPANY.email].forEach((t) => { text(ctx, t, cx, ly, { size: 8.5 }); ly += mm(4.2); });

  // INVOICE + number + date (right)
  text(ctx, 'INVOICE', R, top + pt(20), { size: 20, bold: true, align: 'right' });
  const lx = R - mm(78);
  let ry = top + mm(14);
  text(ctx, 'Invoice No', lx, ry, { size: 9.5 });
  text(ctx, m.saleNo, R, ry, { size: 10, bold: true, align: 'right' });
  ry += mm(5.2);
  text(ctx, 'Date', lx, ry, { size: 9.5 });
  text(ctx, `${m.date}  ${m.time}`, R, ry, { size: 10, align: 'right' });

  // rule under the header
  const ruleY = top + mm(26);
  line(ctx, L, ruleY, R, ruleY, 3);

  // Bill to (left) / payment + cashier (right)
  let by = ruleY + mm(7);
  text(ctx, 'Bill to:', L, by, { size: 9.5 });
  ctx.font = font(11, true);
  text(ctx, fit(ctx, m.customerName, (R - L) * 0.6 - mm(22)), L + mm(22), by, { size: 11, bold: true });
  if (m.customerPhone) { by += mm(4.6); text(ctx, m.customerPhone, L + mm(22), by, { size: 9 }); }
  if (m.customerAddress) {
    ctx.font = font(9, false);
    wrap(ctx, m.customerAddress, (R - L) * 0.6 - mm(22)).slice(0, 1).forEach((l) => { by += mm(4.2); text(ctx, l, L + mm(22), by, { size: 9 }); });
  }
  let py = ruleY + mm(7);
  text(ctx, m.method.toUpperCase() + (m.method === 'Credit' && m.isPaid ? ' (PAID)' : ''), R, py, { size: 12, bold: true, align: 'right' });
  if (m.salesperson) { py += mm(4.6); text(ctx, `Cashier: ${m.salesperson}`, R, py, { size: 8.5, align: 'right' }); }
  if (pageCount > 1) { py += mm(4.2); text(ctx, `Page ${pageNo} of ${pageCount}`, R, py, { size: 8.5, align: 'right' }); }
  return mm(FIRST_HEADER_H);
}

function headerNext(ctx, m, pageNo, pageCount, L, R) {
  let y = mm(TOP_MARGIN_MM);
  text(ctx, COMPANY.name, L, y + pt(12), { size: 12, bold: true });
  text(ctx, `INVOICE  ${m.saleNo}`, R, y + pt(12), { size: 12, bold: true, align: 'right' });
  y += pt(12) + mm(5);
  ctx.font = font(9.5, false);
  text(ctx, fit(ctx, m.customerName, (R - L) * 0.55), L, y, { size: 9.5 });
  text(ctx, `${m.date}   Page ${pageNo} of ${pageCount}`, R, y, { size: 9.5, align: 'right' });
  return mm(TOP_MARGIN_MM + NEXT_HEADER_H);
}

function planPages(m, paper) {
  const usable = paper.heightMm - TOP_MARGIN_MM - BOTTOM_MARGIN_MM;
  const cap = (head, withFooter, cont) =>
    Math.max(1, Math.floor((usable - head - TABLE_HEAD_H - 3 - (withFooter ? footerHeight() : 0) - (cont ? CONT_H : 0)) / ROW_H));
  const pages = []; let i = 0; const n = m.rows.length;
  while (true) {
    const head = pages.length === 0 ? FIRST_HEADER_H - TOP_MARGIN_MM : NEXT_HEADER_H;
    const remaining = n - i;
    if (remaining <= cap(head, true, false)) { pages.push(m.rows.slice(i)); break; }
    let take = Math.min(remaining, cap(head, false, true));
    if (take >= remaining) take = remaining - 1;     // keep at least one row for the last page
    pages.push(m.rows.slice(i, i + take)); i += take;
  }
  return pages;
}

function drawFooter(ctx, m, paper, L, R, top) {
  const mid = L + Math.round((R - L) * 0.5);
  const boxL = mid + mm(8);
  // left: weight, packs, words
  let ly = top + mm(5);
  const packs = m.rows.reduce((s, r) => s + r.qty, 0);
  const parts = [];
  if (m.totalWeight > 0) parts.push(`Net weight: ${fmtQty(m.totalWeight)} kg`);
  parts.push(`${fmtQty(packs)} packs`);
  text(ctx, parts.join('  ·  '), L, ly, { size: 10.5, bold: true });
  ctx.font = font(8.5, false);
  wrap(ctx, amountInWords(m.total), mid - L).slice(0, 3).forEach((l) => { ly += mm(4.6); text(ctx, l, L, ly, { size: 8.5 }); });

  // right: totals
  let ty = top;
  const row = (label, val, bold) => {
    text(ctx, label, boxL, ty + mm(4.2), { size: 9.5, bold });
    text(ctx, val, R, ty + mm(4.2), { size: 9.5, bold, align: 'right' });
    ty += mm(5.4);
  };
  row('Sub total', fmt(m.total + m.discount));
  if (m.discount > 0) row('Discount', `- ${fmt(m.discount)}`);
  ty += mm(1);
  ctx.lineWidth = 3; ctx.strokeRect(boxL - mm(2), ty, R - boxL + mm(2), mm(8.6));
  text(ctx, 'GRAND TOTAL', boxL, ty + mm(5.9), { size: 10.5, bold: true });
  text(ctx, `Rs. ${fmt(m.total)}`, R - mm(2), ty + mm(5.9), { size: 11, bold: true, align: 'right' });
  ty += mm(11);
  if (!m.isPaid) {
    if (m.paidNow > 0) row('Paid', `- ${fmt(m.paidNow)}`);
    row('Balance due', fmt(m.balanceDue), true);
  } else {
    row('Paid', fmt(m.paidNow));
  }
  if (m.outstanding > 0.001) row('Total outstanding', fmt(m.outstanding), true);

  // signature lines at the bottom of the page (dotted)
  const usableBottom = mm(paper.heightMm - BOTTOM_MARGIN_MM);
  const sy = usableBottom - mm(6);
  const w = (R - L - mm(16)) / 3;
  ctx.save(); ctx.setLineDash([2, 4]);
  ['Prepared by', 'Customer signature', 'Authorised by'].forEach((lbl, i) => {
    const x1 = L + i * (w + mm(8));
    line(ctx, x1, sy, x1 + w, sy, 2);
    ctx.save(); ctx.setLineDash([]);
    text(ctx, lbl, x1 + w / 2, sy + mm(4.4), { size: 8.5, align: 'center' });
    ctx.restore();
  });
  ctx.restore();
}

async function renderInvoicePages(sale, customer, opts = {}) {
  ensureFonts();
  const paper = resolvePaper(opts);
  const m = buildInvoiceModel(sale, customer, opts);
  const plan = planPages(m, paper);
  const logo = await loadLogoImage();
  const total = plan.length;
  const out = [];
  plan.forEach((rows, idx) => {
    const { canvas, ctx, W } = newPage(paper);
    const L = mm(SIDE_MARGIN_MM); const R = L + Math.min(W - 2 * L, mm(PRINT_WIDTH_MM));
    const isLast = idx === total - 1;
    const usableBottom = mm(paper.heightMm - BOTTOM_MARGIN_MM);
    let y = idx === 0 ? headerFirst(ctx, m, 1, total, L, R, logo) : headerNext(ctx, m, idx + 1, total, L, R);

    // columns (right edges)
    const xAmt = R; const xRate = R - mm(34); const xQty = R - mm(66); const xPack = R - mm(88);
    const th = mm(TABLE_HEAD_H);
    line(ctx, L, y, R, y, 3);
    const hy = y + mm(5);
    text(ctx, '#', L + mm(1), hy, { size: 9.5, bold: true });
    text(ctx, 'Description', L + mm(10), hy, { size: 9.5, bold: true });
    text(ctx, 'Pack', xPack, hy, { size: 9.5, bold: true, align: 'right' });
    text(ctx, 'Qty', xQty, hy, { size: 9.5, bold: true, align: 'right' });
    text(ctx, 'Unit price', xRate, hy, { size: 9.5, bold: true, align: 'right' });
    text(ctx, 'Amount', xAmt, hy, { size: 9.5, bold: true, align: 'right' });
    y += th;
    line(ctx, L, y, R, y, 2);
    y += mm(1);

    const startNo = plan.slice(0, idx).reduce((s, r) => s + r.length, 0);
    const descW = xPack - mm(18) - (L + mm(10));
    rows.forEach((r, i) => {
      const base = y + mm(5.2);
      text(ctx, startNo + i + 1, L + mm(1), base, { size: 10 });
      ctx.font = font(10, true);
      text(ctx, fit(ctx, r.name, descW), L + mm(10), base, { size: 10, bold: true });
      text(ctx, r.weightKg != null ? `${fmtQty(r.weightKg)}kg` : '', xPack, base, { size: 10, align: 'right' });
      text(ctx, fmtQty(r.qty), xQty, base, { size: 10, align: 'right' });
      text(ctx, fmt(r.rate), xRate, base, { size: 10, align: 'right' });
      text(ctx, fmt(r.amount), xAmt, base, { size: 10, bold: true, align: 'right' });
      y += mm(ROW_H);
    });
    y += mm(1);
    line(ctx, L, y, R, y, 2);

    if (isLast) drawFooter(ctx, m, paper, L, R, y + mm(2));
    else text(ctx, 'Continued on the next page', R, y + mm(5), { size: 9.5, bold: true, align: 'right' });

    out.push(toBlackWhitePng(canvas));
  });
  return out;
}

// ── Test page ───────────────────────────────────────────────────────────────
function renderTestPage(opts = {}) {
  ensureFonts();
  const paper = resolvePaper(opts);
  const { canvas, ctx, W, H } = newPage(paper);
  const wMm = paper.widthMm; const hMm = paper.heightMm;

  // rulers are drawn without the offset, so they always show the real paper edge
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  line(ctx, 0, mm(8), mm(wMm), mm(8), 2);
  for (let v = 0; v <= wMm; v += 5) {
    const long = v % 10 === 0;
    line(ctx, mm(v), mm(8), mm(v), mm(long ? 2 : 5), long ? 3 : 2);
    if (v % 20 === 0 && mm(v) < mm(wMm) - 20) text(ctx, v, Math.max(mm(v), 14), mm(8) + pt(7) + mm(1.2), { size: 7, align: v === 0 ? 'left' : 'center' });
  }
  line(ctx, mm(8), 0, mm(8), mm(hMm), 2);
  for (let v = 0; v <= hMm; v += 5) {
    const long = v % 10 === 0;
    line(ctx, mm(8), mm(v), mm(long ? 2 : 5), mm(v), long ? 3 : 2);
    if (v % 20 === 0 && v > 0) text(ctx, v, mm(9.5), mm(v) + 5, { size: 7 });
  }
  ctx.restore();
  // box 14 mm from both sides, 20 mm below the top
  const bx = mm(SIDE_MARGIN_MM); const by = mm(20);
  ctx.lineWidth = 3; const boxW = Math.min(W - 2 * bx, mm(PRINT_WIDTH_MM));
  ctx.strokeRect(bx, by, boxW, mm(Math.min(60, hMm - 40)));
  text(ctx, 'DOT MATRIX TEST PAGE', bx + mm(5), by + mm(9), { size: 14, bold: true });
  text(ctx, `Paper ${wMm} x ${hMm} mm    Offset right ${paper.offsetXmm} mm, down ${paper.offsetYmm} mm`, bx + mm(5), by + mm(16), { size: 9.5 });
  text(ctx, 'සහල් පිටි  ගෝධම පිටි  රවා  ක්‍රීම්  ශ්‍රී ලංකා  1,250.00', bx + mm(5), by + mm(25), { size: 12 });
  text(ctx, 'Matheesha Flour Mill  0123456789  Rs. 12,345.67', bx + mm(5), by + mm(32), { size: 12, bold: true });
  const notes = [
    'The box must be 14 mm from the left and right edge of the paper and 20 mm below the top edge.',
    'Printed too far left / up  -> increase the offset right / down.  Too far right / down -> use a negative offset.',
    'Set the top of form on the printer once (use the paper tear-off), then adjust here in mm.',
  ];
  let ny = by + mm(40);
  notes.forEach((n) => { if (ny < by + mm(Math.min(60, hMm - 40)) - mm(2)) { ctx.font = font(8, false); wrap(ctx, n, boxW - mm(10)).forEach((l) => { text(ctx, l, bx + mm(5), ny, { size: 8 }); ny += mm(3.6); }); } });
  // cross marks in the corners of the safe area
  [[SIDE_MARGIN_MM, 20], [SIDE_MARGIN_MM + Math.min(wMm - 2 * SIDE_MARGIN_MM, PRINT_WIDTH_MM), 20]].forEach(([cx, cy]) => { line(ctx, mm(cx) - 12, mm(cy), mm(cx) + 12, mm(cy)); line(ctx, mm(cx), mm(cy) - 12, mm(cx), mm(cy) + 12); });
  return [toBlackWhitePng(canvas)];
}

// ── Windows printing ────────────────────────────────────────────────────────
const PS_PRINT = `
param([string]$Printer,[string]$Files,[int]$W,[int]$H,[int]$Dpi)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$script:list = @($Files -split '\\|' | Where-Object { $_ -ne '' })
$script:dpi = $Dpi
$script:idx = 0
$pd = New-Object System.Drawing.Printing.PrintDocument
$pd.PrinterSettings.PrinterName = $Printer
if (-not $pd.PrinterSettings.IsValid) { throw "Printer not found: $Printer" }
$pd.DocumentName = 'Invoice'
$pd.OriginAtMargins = $false
$pd.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins(0,0,0,0)
$paper = $null
foreach ($ps in $pd.PrinterSettings.PaperSizes) {
  if ([math]::Abs($ps.Width - $W) -le 12 -and [math]::Abs($ps.Height - $H) -le 12) { $paper = $ps; break }
}
if ($paper -eq $null) { $paper = New-Object System.Drawing.Printing.PaperSize('DotInvoice', $W, $H) }
$pd.DefaultPageSettings.PaperSize = $paper
$pd.add_PrintPage({
  param($sender,$e)
  $img = [System.Drawing.Image]::FromFile($script:list[$script:idx])
  try {
    $e.Graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
    $e.Graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
    $hx = $e.PageSettings.HardMarginX
    $hy = $e.PageSettings.HardMarginY
    $dw = [int][math]::Round($img.Width * 100 / $script:dpi)
    $dh = [int][math]::Round($img.Height * 100 / $script:dpi)
    $e.Graphics.DrawImage($img, [int](-$hx), [int](-$hy), $dw, $dh)
  } finally { $img.Dispose() }
  $script:idx++
  $e.HasMorePages = ($script:idx -lt $script:list.Count)
})
$pd.Print()
`;

function assertWindows() {
  if (process.platform !== 'win32') {
    throw Object.assign(
      new Error('Dot matrix printing works from the desktop app on the PC that has the printer.'),
      { statusCode: 400 }
    );
  }
}

function runPowerShell(args, timeout) {
  return new Promise((resolve, reject) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args],
      { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message || 'PowerShell failed').toString().trim().split('\n')[0]));
        resolve(stdout.toString());
      });
  });
}

async function printPngs(pngs, printerName, opts) {
  assertWindows();
  if (!printerName || typeof printerName !== 'string') {
    throw Object.assign(new Error('Select the dot matrix printer first.'), { statusCode: 400 });
  }
  const paper = resolvePaper(opts);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dotinv-'));
  const files = pngs.map((b, i) => { const f = path.join(dir, `p${i + 1}.png`); fs.writeFileSync(f, b); return f; });
  const script = path.join(dir, 'print.ps1');
  fs.writeFileSync(script, PS_PRINT, 'utf8');
  const w100 = Math.round((paper.widthMm / 25.4) * 100);
  const h100 = Math.round((paper.heightMm / 25.4) * 100);
  try {
    await runPowerShell(['-File', script, '-Printer', printerName, '-Files', files.join('|'),
      '-W', String(w100), '-H', String(h100), '-Dpi', String(DPI)], 60000);
    logger.info(`Dot matrix: ${pngs.length} page(s) sent to "${printerName}"`);
    return { success: true, pages: pngs.length };
  } finally {
    setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* ignore */ } }, 15000);
  }
}

async function listPrinters() {
  if (process.platform !== 'win32') return { supported: false, printers: [] };
  const out = await runPowerShell(['-Command',
    'Get-CimInstance Win32_Printer | Select-Object Name,DriverName,PortName,Default | ConvertTo-Json -Compress'], 15000);
  let arr = [];
  try { const j = JSON.parse(out.trim() || '[]'); arr = Array.isArray(j) ? j : [j]; } catch (_) { arr = []; }
  const printers = arr.map((p) => ({ name: p.Name, driver: p.DriverName, port: p.PortName, isDefault: !!p.Default }));
  printers.sort((a, b) => (/epson|lq/i.test(b.name + b.driver) ? 1 : 0) - (/epson|lq/i.test(a.name + a.driver) ? 1 : 0));
  return { supported: true, printers };
}

// ── Logo (stored in SystemConfig, key dotInvoice.logo) ──────────────────────
const LOGO_KEY = 'dotInvoice.logo';
const cfg = () => require('./systemConfig.service');
async function getLogo() { return cfg().getValue(LOGO_KEY, null); }
async function setLogo(dataUrl, userId = null) {
  if (typeof dataUrl !== 'string' || !/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(dataUrl)) {
    throw Object.assign(new Error('Logo must be a PNG, JPG or WEBP image.'), { statusCode: 422 });
  }
  if (dataUrl.length > 400000) throw Object.assign(new Error('Logo image is too large.'), { statusCode: 413 });
  await loadImage(dataUrl);   // throws if it is not a readable image
  await cfg().setValue(LOGO_KEY, dataUrl, userId);
  return { hasLogo: true, dataUrl };
}
async function clearLogo(userId = null) { await cfg().setValue(LOGO_KEY, null, userId); return { hasLogo: false, dataUrl: null }; }
async function getLogoInfo() { const d = await getLogo(); return { hasLogo: !!d, dataUrl: d || null }; }

// ── Public API ──────────────────────────────────────────────────────────────
const toDataUrls = (pngs) => pngs.map((b) => `data:image/png;base64,${b.toString('base64')}`);

async function previewInvoice(sale, customer, opts = {}) {
  const paper = resolvePaper(opts);
  const pngs = await renderInvoicePages(sale, customer, opts);
  return { pages: toDataUrls(pngs), pageCount: pngs.length, widthMm: paper.widthMm, heightMm: paper.heightMm };
}
async function printInvoice(sale, customer, opts = {}) {
  assertWindows();
  const pngs = await renderInvoicePages(sale, customer, opts);
  return printPngs(pngs, opts.printerName, opts);
}
async function previewTestPage(opts = {}) {
  const paper = resolvePaper(opts);
  return { pages: toDataUrls(renderTestPage(opts)), pageCount: 1, widthMm: paper.widthMm, heightMm: paper.heightMm };
}
async function printTestPage(opts = {}) {
  assertWindows();
  return printPngs(renderTestPage(opts), opts.printerName, opts);
}

module.exports = {
  PRESETS, DPI, renderInvoicePages, renderTestPage,
  previewInvoice, printInvoice, previewTestPage, printTestPage, listPrinters, getLogoInfo, setLogo, clearLogo, amountInWords, resolvePaper,
};
