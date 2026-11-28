const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const rowPattern = /^\s*(?:\d{1,3}\s+)?([A-Z]{3})\s*(\d{1,2})\s+([A-Z]{3})\s*(\d{1,2})\s+(.+)$/i;
const day = 86400000;

function resolveDate(month, number, start, end) {
  const index = months.indexOf(month.toUpperCase());
  if (index < 0) return null;
  for (let year = new Date(end).getUTCFullYear(); year >= new Date(start).getUTCFullYear(); year--) {
    const value = new Date(Date.UTC(year, index, Number(number)));
    if (value.getUTCMonth() === index && value >= start && value <= end) return value;
  }
  return null;
}

export function parsePdfRows(lines, issuer, start, end) {
  const first = Date.parse(start), last = Date.parse(end);
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || last - first > 62 * day) {
    throw new Error('Enter the start and end dates printed on one statement.');
  }
  const rows = [['Date', 'Payee', 'Amount']];
  for (const line of lines) {
    const match = rowPattern.exec(line);
    if (!match) continue;
    const [, month, number, postMonth, postNumber, details] = match;
    const posted = resolveDate(postMonth, postNumber, first, last);
    const purchased = posted && resolveDate(month, number, first - 31 * day, posted);
    if (!purchased) continue;
    const amount = issuer === 'td'
      ? /\s(-?\s*\$\s*\d[\d,]*\.\d{2})(?=\s|$)/.exec(details)
      : /\s(-?\s*\$?\s*\d[\d,]*\.\d{2})(?:\s*(CR|-))?\s*$/i.exec(details);
    if (!amount) continue;
    const value = Number(amount[1].replace(/[\s$,]/g, ''));
    const payee = details.slice(0, amount.index).trim();
    if (payee && value) rows.push([purchased.toISOString().slice(0, 10), payee, (amount[2] ? Math.abs(value) : -value).toFixed(2)]);
  }
  if (rows.length === 1) throw new Error('No transactions found. Check the issuer and billing dates. Scanned PDFs require manual entry.');
  return rows;
}

export function pageLines(items) {
  const lines = [];
  const positioned = items.filter(item => item.str?.trim())
    .map(item => ({x: item.transform[4], y: item.transform[5], text: item.str.trim()}))
    .sort((a, b) => b.y - a.y);
  for (const item of positioned) {
    const line = lines.at(-1);
    if (line && line.y - item.y <= 2.5) line.parts.push(item);
    else lines.push({y: item.y, parts: [item]});
  }
  return lines.map(({parts}) => parts.sort((a, b) => a.x - b.x).map(part => part.text).join(' '));
}

export async function readPdfStatement(file, issuer, start, end) {
  if (file.size > 15_000_000) throw new Error('Choose a PDF smaller than 15 MB.');
  const pdfjs = await import('/vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';
  const task = pdfjs.getDocument({data: await file.arrayBuffer(), isEvalSupported: false, enableXfa: false, useWasm: false});
  try {
    const document = await task.promise;
    if (document.numPages > 60) throw new Error('Choose a PDF with at most 60 pages.');
    const lines = [];
    for (let number = 1; number <= document.numPages; number++) {
      const page = await document.getPage(number);
      lines.push(...pageLines((await page.getTextContent()).items));
    }
    return parsePdfRows(lines, issuer, start, end);
  } finally {
    await task.destroy();
  }
}
