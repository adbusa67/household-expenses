function readRows(text, delimiter) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closed = false;
  const finishField = () => {
    row.push(field);
    field = '';
    closed = false;
  };
  const finishRow = () => {
    finishField();
    if (row.some(value => value.trim())) rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
        closed = true;
      } else {
        field += char;
      }
    } else if (char === delimiter) {
      finishField();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      finishRow();
    } else if (char === '"' && !field && !closed) {
      quoted = true;
    } else if (!closed && char !== '"') {
      field += char;
    } else if (!closed || !/\s/.test(char)) {
      throw new Error('The CSV has an invalid quoted field.');
    }
  }
  if (quoted) throw new Error('The CSV has an unclosed quoted field.');
  finishRow();
  return rows;
}

export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  let best = null;
  for (const delimiter of [',', ';', '\t']) {
    try {
      const rows = readRows(text, delimiter);
      const width = rows[0]?.length || 0;
      if (width >= 2 && rows.length >= 2 && rows.every(row => row.length === width) && (!best || width > best[0].length)) best = rows;
    } catch {
      // Other delimiters may still parse this statement.
    }
  }
  if (!best) throw new Error('Choose a CSV with a header, at least one transaction, and the same columns on every row.');
  return best;
}

export function parseDate(raw, format) {
  const pieces = raw.trim().split(/[-/.]/);
  if (pieces.length !== 3) throw new Error('Date does not match the selected format.');
  const order = { ymd: [0, 1, 2], mdy: [2, 0, 1], dmy: [2, 1, 0] }[format];
  if (!order) throw new Error('Choose a date format.');
  const [year, month, day] = order.map(index => pieces[index]);
  if (!/^\d{4}$/.test(year) || !/^\d{1,2}$/.test(month) || !/^\d{1,2}$/.test(day)) {
    throw new Error('Date does not match the selected format.');
  }
  const iso = [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
  const date = new Date(iso + 'T00:00:00Z');
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== iso || Number(year) < 1900) {
    throw new Error('Date is invalid.');
  }
  return iso;
}

export function parseAmount(raw) {
  let value = raw.trim().replace(/[−–]/g, '-').replace(/^(CAD|C\$|\$)\s*/i, '');
  const brackets = /^\(.*\)$/.test(value);
  if (brackets) value = value.slice(1, -1).trim();
  value = value.replace(/^([+-]?)\s*(CAD|C\$|\$)\s*/i, '$1');
  const match = /^([+-]?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match || (brackets && match[1])) throw new Error('Use a valid CAD amount, such as -205.95.');
  const cents = Number(match[2].replaceAll(',', '')) * 100 + Number((match[3] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) throw new Error('Amount is too large.');
  return (brackets || match[1] === '-') ? -cents : cents;
}

export async function sourceId(row, occurrence) {
  const payee = row.payee.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  const input = JSON.stringify([row.account_id, row.date, payee, row.amount_cents, occurrence]);
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
  return 'v1-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}
