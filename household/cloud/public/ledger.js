import { parseCsv, parseDate, parseAmount, sourceId } from './statement.js';

const $ = id => document.getElementById(id);
const dollars = new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' });
const money = cents => dollars.format(cents / 100);
const categories = ['Uncategorized', 'Income', 'Opening Balance', 'Rent', 'Groceries', 'Fuel', 'Card Fees', 'Utilities', 'Transportation', 'Household', 'Other'];
const columnFields = ['date-column', 'payee-column', 'amount-column', 'debit-column', 'credit-column'];
const previewLimit = 200;
let accounts = [];
let transactions = [];
let totals = [];
let editing = null;
let statement = [];
let preview = [];

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content != null) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function fillOptions(select, choices, placeholder) {
  const prior = select.value;
  select.replaceChildren();
  if (placeholder != null) select.add(new Option(placeholder, ''));
  for (const [value, label] of choices) select.add(new Option(label, value));
  if ([...select.options].some(option => option.value === prior && prior)) select.value = prior;
}

function accountName(id) {
  return accounts.find(account => account.id === id)?.name || id;
}

function describeSplits(row) {
  return row.splits.map(split => {
    const label = split.transfer_account_id
      ? 'Transfer to ' + accountName(split.transfer_account_id)
      : split.category || 'Uncategorized';
    return row.splits.length > 1 ? label + ' (' + money(Math.abs(split.amount_cents)) + ')' : label;
  }).join(' · ');
}

let categoryTotals = [];
const chartColors = ['#08695b','#4772a6','#b05139','#a77321','#8152a1','#328180','#526371','#ba557f'];

function renderCategories(month) {
  const sums = new Map();
  for (const row of categoryTotals) {
    if (!month || row.month === month) sums.set(row.category, (sums.get(row.category) || 0) + row.spending_cents);
  }
  const ordered = [...sums].sort((a,b) => b[1] - a[1]);
  const groups = ordered.length > 8 ? [...ordered.slice(0,7), ['Remaining categories', ordered.slice(7).reduce((n, [,v]) => n + v, 0)]] : ordered;
  const panel = $('category-chart');
  if (!groups.length) {
    panel.replaceChildren(element('p', 'No categorized spending for this period.'));
    return;
  }
  const canvas = element('canvas');
  canvas.width = canvas.height = 180;
  canvas.setAttribute('aria-hidden', 'true');
  const context = canvas.getContext('2d');
  const legend = element('ul');
  const total = groups.reduce((sum, [, value]) => sum + value, 0);
  let angle = -Math.PI / 2;
  for (const [[category, value], index] of groups.map((group, index) => [group, index])) {
    const finish = angle + (value / total) * Math.PI * 2;
    context.beginPath();
    context.arc(90, 90, 71, angle, finish);
    context.lineWidth = 29;
    context.strokeStyle = chartColors[index];
    context.stroke();
    angle = finish;
    legend.append(element('li', category + ' · ' + money(value) + ' (' + Math.round(value * 100 / total) + '%)'));
  }
  panel.replaceChildren(canvas, legend);
}

function render() {
  const selected = $('account-filter').value;
  $('overall').textContent = money(accounts.reduce((total, account) => total + account.balance_cents, 0));
  const month = $('month-filter').value;
  renderCategories(month);
  const visibleTotals = month ? totals.filter(row => row.month === month) : totals;
  $('inflows').textContent = money(visibleTotals.reduce((total, month) => total + month.income_cents, 0));
  $('spending').textContent = money(visibleTotals.reduce((total, month) => total + month.spending_cents, 0));

  $('accounts').replaceChildren(...accounts.map(account => {
    const item = element('li');
    const button = element('button');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(account.id === selected));
    button.append(element('span', account.name), element('strong', money(account.balance_cents)));
    button.addEventListener('click', () => {
      $('account-filter').value = account.id === selected ? '' : account.id;
      render();
    });
    item.append(button);
    return item;
  }));

  const rows = transactions.flatMap(row => [
    { ...row, details: describeSplits(row) },
    ...row.splits.filter(split => split.transfer_account_id).map(split => ({
      ...row,
      account_id: split.transfer_account_id,
      amount_cents: -split.amount_cents,
      details: 'Transfer from ' + accountName(row.account_id),
      linked: true,
    })),
  ]).filter(row => !selected || row.account_id === selected)
    .sort((first, second) => second.date.localeCompare(first.date));

  // Show both account views of each transfer. Totals above use the original split once.
  $('transactions').replaceChildren(...rows.map(row => {
    const tr = element('tr');
    tr.append(
      element('td', row.date),
      element('td', row.payee),
      element('td', accountName(row.account_id)),
      element('td', row.details),
      element('td', money(row.amount_cents), row.amount_cents > 0 ? 'number credit' : 'number'),
    );
    const actions = element('td');
    if (!row.linked) {
      const button = element('button', 'Edit', 'edit-entry');
      button.type = 'button';
      button.setAttribute('aria-label', 'Edit ' + row.payee);
      button.addEventListener('click', () => openManual(row));
      actions.append(button);
    }
    tr.append(actions);
    return tr;
  }));
  $('empty').hidden = rows.length > 0;
  $('history-limit').hidden = transactions.length < 200;
}

async function api(method, payload) {
  const response = await fetch('/api/ledger' + (method === 'GET' && $('month-filter').value ? '?month=' + encodeURIComponent($('month-filter').value) : ''), {
    method,
    cache: 'no-store',
    headers: payload ? { 'Content-Type': 'application/json' } : undefined,
    body: payload ? JSON.stringify(payload) : undefined,
  });
  if (response.status === 401) throw new Error('Open the ledger with your household sign-in to continue.');
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'The ledger could not complete the request.');
  return data;
}

async function refresh(message = '') {
  const requestedMonth = $('month-filter').value;
  const data = await api('GET');
  if ($('month-filter').value !== requestedMonth) return;
  accounts = data.accounts;
  transactions = data.transactions;
  totals = data.monthly_totals;
  categoryTotals = data.category_totals || [];
  $('ai-categories').hidden = !data.ai_configured;
  const formatter = new Intl.DateTimeFormat('en-CA', {month: 'long', year: 'numeric', timeZone: 'UTC'});
  fillOptions($('month-filter'), totals.map(({month}) => [month, formatter.format(new Date(month + '-01T00:00:00Z'))]), 'All months');
  $('month-filter').value = requestedMonth;
  const accountOptions = accounts.map(({ id, name }) => [id, name]);
  fillOptions($('account-filter'), accountOptions, 'All accounts');
  fillOptions($('manual-account'), accountOptions);
  fillOptions($('import-account'), accountOptions);
  syncManualType();
  render();
  $('status').textContent = message;
  $('open-manual').disabled = !accounts.length;
  $('open-import').disabled = !accounts.length;
}

function syncManualType() {
  const type = $('manual-type').value;
  const source = $('manual-account').value;
  $('destination-field').hidden = type === 'standard';
  $('load-field').hidden = type !== 'checkout';
  $('fee-field').hidden = type !== 'checkout';
  $('manual-category-field').hidden = type !== 'standard';
  $('manual-destination').required = type !== 'standard';
  $('manual-load').required = type === 'checkout';
  const destinations = accounts.filter(account => account.id !== source && (type !== 'checkout' || account.id === 'vanilla'));
  fillOptions($('manual-destination'), destinations.map(({ id, name }) => [id, name]), 'Choose destination');
  if (type === 'checkout' && destinations.length === 1) $('manual-destination').value = destinations[0].id;
}

function normalSplit(amount, category) {
  return [{ category, amount_cents: amount, transfer_account_id: null }];
}

function transferSplit(amount, destination) {
  if (amount >= 0) throw new Error('Enter the transfer as an outflow in the source account.');
  if (!destination) throw new Error('Choose a destination account.');
  return { category: null, amount_cents: amount, transfer_account_id: destination };
}

function checkoutSplits(amount, load, destination, fee = null) {
  if (load <= 0 || load >= -amount) throw new Error('Enter a positive prepaid load smaller than the total checkout outflow.');
  const remainder = -amount - load;
  const activation = fee ?? remainder;
  if (activation <= 0 || activation > remainder) throw new Error('Enter a positive fee no larger than the amount left after the prepaid load.');
  return [
    transferSplit(-load, destination),
    ...normalSplit(-activation, 'Card Fees'),
    ...(activation < remainder ? normalSplit(activation - remainder, 'Groceries') : []),
  ];
}

function validatePayee(name) {
  if (!name || name.length > 100 || /[\r\n\x00-\x1f]/.test(name)) throw new Error('Enter a payee of 1–100 characters.');
  if (/(?:\d[ -]?){12,}/.test(name)) throw new Error('Remove card or account numbers from the payee.');
  return name;
}

function statementPayee(value) {
  const cleaned = value.normalize('NFKC')
    .replace(/(?:[0-9][ -]?){12,}/g, '[reference removed] ')
    .replace(/\s+/g, ' ')
    .trim();
  return validatePayee(cleaned);
}

async function saveRows(rows, dialog) {
  const summary = await api('POST', { transactions: rows });
  dialog.close();
  try {
    await refresh('Saved ' + summary.added + ' · Already recorded ' + summary.skipped);
  } catch {
    $('status').textContent = 'Transactions were saved. Reload to see the updated balances.';
  }
}

$('account-filter').addEventListener('change', render);
fillOptions($('manual-category'), categories.map(category => [category, category]));
for (const field of ['manual-type', 'manual-account']) $(field).addEventListener('change', syncManualType);
for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
function openManual(row = null) {
  editing = row;
  $('manual-form').reset();
  $('manual-title').textContent = row ? 'Edit transaction category' : 'Add transaction';
  const today = new Date();
  today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
  $('manual-date').value = today.toISOString().slice(0, 10);
  $('manual-error').textContent = '';
  for (const field of ['manual-account', 'manual-date', 'manual-payee', 'manual-amount']) {
    $(field).disabled = Boolean(row);
  }
  if (row) {
    $('manual-account').value = row.account_id;
    $('manual-date').value = row.date;
    $('manual-payee').value = row.payee;
    $('manual-amount').value = (row.amount_cents / 100).toFixed(2);
    const transfer = row.splits.find(split => split.transfer_account_id);
    const fee = row.splits.find(split => split.category === 'Card Fees');
    const category = row.splits[0]?.category;
    if (transfer?.transfer_account_id === 'vanilla' && fee) {
      $('manual-type').value = 'checkout';
      $('manual-load').value = (-transfer.amount_cents / 100).toFixed(2);
      $('manual-fee').value = (-fee.amount_cents / 100).toFixed(2);
    } else if (transfer) {
      $('manual-type').value = 'transfer';
    } else if (categories.includes(category)) {
      $('manual-category').value = category;
    }
    syncManualType();
    if (transfer) $('manual-destination').value = transfer.transfer_account_id;
  } else if ($('account-filter').value) {
    $('manual-account').value = $('account-filter').value;
  }
  syncManualType();
  $('manual-dialog').showModal();
}
$('open-manual').addEventListener('click', () => openManual());

$('manual-form').addEventListener('submit', async event => {
  event.preventDefault();
  const error = $('manual-error');
  const submit = event.submitter;
  submit.disabled = true;
  error.textContent = '';
  try {
    const account_id = $('manual-account').value;
    const date = parseDate($('manual-date').value, 'ymd');
    const payee = validatePayee($('manual-payee').value.trim());
    const amount_cents = parseAmount($('manual-amount').value);
    const choice = $('manual-type').value;
    const destination = $('manual-destination').value;
    if (!amount_cents) throw new Error('Enter a nonzero amount.');
    let splits = normalSplit(amount_cents, $('manual-category').value);
    if (choice === 'transfer') splits = [transferSplit(amount_cents, destination)];
    if (choice === 'checkout') {
      const fee = $('manual-fee').value.trim();
      splits = checkoutSplits(amount_cents, parseAmount($('manual-load').value), destination, fee ? parseAmount(fee) : null);
    }
    if (editing) {
      await api('PATCH', { id: editing.id, splits });
      $('manual-dialog').close();
      await refresh('Transaction updated.').catch(() => {
        $('status').textContent = 'Transaction updated. Reload to see the updated balances.';
      });
      return;
    }
    const row = { account_id, date, payee, amount_cents, splits };
    await saveRows([{ ...row, source_id: await sourceId(row, 1) }], $('manual-dialog'));
  } catch (exception) {
    error.textContent = exception.message;
  } finally {
    submit.disabled = false;
  }
});

function clearPreview() {
  preview = [];
  $('preview').hidden = true;
  $('preview-rows').replaceChildren();
}

$('import-dialog').addEventListener('close', () => {
  $('import-form').reset();
  $('mapping').hidden = true;
  $('import-error').textContent = '';
  statement = [];
  clearPreview();
});
$('open-import').addEventListener('click', () => {
  if ($('account-filter').value) $('import-account').value = $('account-filter').value;
  $('import-dialog').showModal();
});

function updateAmountMode() {
  const signed = $('amount-mode').value === 'signed';
  for (const id of ['amount-field', 'flip-field']) $(id).hidden = !signed;
  for (const id of ['debit-field', 'credit-field']) $(id).hidden = signed;
  $('amount-column').required = signed;
  $('debit-column').required = !signed;
  $('credit-column').required = !signed;
}

function autoColumn(id, labels) {
  const index = statement[0].findIndex(value => labels.includes(value.trim().toLowerCase()));
  $(id).value = index === -1 ? '' : String(index);
}

function configureMapping() {
  for (const field of columnFields) {
    fillOptions($(field), statement[0].map((name, index) => [String(index), name.trim() || 'Column ' + (index + 1)]), 'Choose column');
  }
  autoColumn('date-column', ['date', 'transaction date', 'trans date', 'posting date']);
  autoColumn('payee-column', ['payee', 'description', 'merchant', 'transaction description']);
  autoColumn('amount-column', ['amount', 'transaction amount', 'amount (cad)', 'cad amount']);
  autoColumn('debit-column', ['debit', 'withdrawal', 'withdrawals', 'money out']);
  autoColumn('credit-column', ['credit', 'deposit', 'deposits', 'money in']);
  $('amount-mode').value = !$('amount-column').value && $('debit-column').value && $('credit-column').value ? 'separate' : 'signed';
  updateAmountMode();
  $('mapping').hidden = false;
}

$('import-file').addEventListener('change', async () => {
  clearPreview();
  const error = $('import-error');
  error.textContent = '';
  const file = $('import-file').files[0];
  statement = [];
  $('mapping').hidden = true;
  const pdf = Boolean(file && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)));
  $('pdf-options').hidden = !pdf;
  if (pdf) {
    for (const id of ['pdf-issuer', 'pdf-start', 'pdf-end']) $(id).value = '';
    $('read-pdf').click();
  }
  if (!file || pdf) return;
  try {
    if (file.size > 2_000_000) throw new Error('Choose a CSV file smaller than 2 MB.');
    const raw = await file.arrayBuffer();
    if ($('import-file').files[0] !== file) return;
    const bytes = new Uint8Array(raw);
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    let content;
    try {
      content = new TextDecoder(encoding, { fatal: true }).decode(raw);
    } catch (exception) {
      if (encoding !== 'utf-8') throw exception;
      content = new TextDecoder('windows-1252', { fatal: true }).decode(raw);
    }
    statement = parseCsv(content);
    configureMapping();
  } catch (exception) {
    error.textContent = exception.message;
  }
});

for (const name of ['import-account', 'amount-mode', 'date-format', 'flip-sign', ...columnFields]) {
  $(name).addEventListener('change', () => {
    updateAmountMode();
    clearPreview();
  });
}

function statementAmount(row, mode) {
  if (mode === 'signed') {
    const amount = parseAmount(row[Number($('amount-column').value)]);
    return $('flip-sign').checked ? -amount : amount;
  }
  const debit = row[Number($('debit-column').value)].trim();
  const credit = row[Number($('credit-column').value)].trim();
  const outflow = debit ? Math.abs(parseAmount(debit)) : 0;
  const inflow = credit ? Math.abs(parseAmount(credit)) : 0;
  if (outflow && inflow) throw new Error('A row has both a debit and a credit.');
  return inflow - outflow;
}

function classification(row, choice, load, fee) {
  if (choice === 'checkout:vanilla') {
    return checkoutSplits(row.amount_cents, parseAmount(load), 'vanilla', fee.trim() ? parseAmount(fee) : null);
  }
  if (choice.startsWith('transfer:')) return [transferSplit(row.amount_cents, choice.slice(9))];
  return normalSplit(row.amount_cents, choice);
}

function suggestCategory(row) {
  const payee = row.payee.toLowerCase();
  if (/food basics|freshco|nofrills|no frills|metro|sobeys|loblaws|walmart|costco|grocer/.test(payee)) return 'Groceries';
  if (/petro.canada|shell|esso|pioneer|ultramar|fuel/.test(payee)) return 'Fuel';
  if (/annual fee|membership fee|interest charge|activation fee/.test(payee)) return 'Card Fees';
  if (/uber|lyft|presto|parking|transit/.test(payee)) return 'Transportation';
  if (/hydro|enbridge|rogers|bell canada|telus/.test(payee)) return 'Utilities';
  if (/salary|payroll/.test(payee) && row.amount_cents > 0) return 'Income';
  return 'Uncategorized';
}

function renderPreview() {
  $('preview-count').textContent = preview.length + (preview.length === 1 ? ' transaction' : ' transactions');
  $('preview-rows').replaceChildren(...preview.map(row => {
    const tr = element('tr');
    const include = element('input');
    include.type = 'checkbox';
    const payment = ['amex', 'td-credit', 'scotia-credit'].includes(row.account_id)
      && row.amount_cents > 0 && /\b(pay(?:ment|ments|t)|pymt|autopay|paiement)\b/i.test(row.payee);
    include.checked = !payment;
    include.disabled = payment;
    if (payment) include.title = 'Credit-card payment excluded from spending';
    include.setAttribute('aria-label', 'Include ' + row.payee);
    const choice = element('select');
    choice.setAttribute('aria-label', 'Category or transfer for ' + row.payee);
    const choices = categories.map(category => [category, category]);
    if (row.amount_cents < 0) {
      choices.push(...accounts.filter(account => account.id !== row.account_id).map(account => ['transfer:' + account.id, 'Transfer to ' + account.name]));
      if (row.account_id !== 'vanilla') choices.push(['checkout:vanilla', 'Prepaid load with fee']);
    }
    fillOptions(choice, choices);
    choice.value = suggestCategory(row);
    const load = element('input');
    load.inputMode = 'decimal';
    load.placeholder = 'Load amount';
    load.setAttribute('aria-label', 'Prepaid load amount for ' + row.payee);
    const fee = element('input');
    fee.inputMode = 'decimal';
    fee.placeholder = 'Fee (optional)';
    fee.setAttribute('aria-label', 'Activation fee for ' + row.payee);
    load.hidden = true;
    fee.hidden = true;
    choice.addEventListener('change', () => {
      load.hidden = fee.hidden = choice.value !== 'checkout:vanilla';
    });
    row.control = { include, choice, load, fee };
    const includeCell = element('td');
    const classifyCell = element('td');
    includeCell.append(include);
    classifyCell.append(choice, load, fee);
    tr.append(includeCell, element('td', row.date), element('td', row.payee), element('td', money(row.amount_cents), 'number'), classifyCell);
    return tr;
  }));
  $('preview').hidden = false;
}

$('import-form').addEventListener('submit', event => {
  event.preventDefault();
  clearPreview();
  const error = $('import-error');
  error.textContent = '';
  try {
    const mode = $('amount-mode').value;
    const amountFields = mode === 'signed' ? ['amount-column'] : ['debit-column', 'credit-column'];
    const used = ['date-column', 'payee-column', ...amountFields].map(id => $(id).value);
    if (used.includes('') || new Set(used).size !== used.length) throw new Error('Choose a different file column for each field.');
    const account_id = $('import-account').value;
    const occurrences = new Map();
    preview = statement.slice(1).map((row, index) => {
      try {
        const date = parseDate(row[Number($('date-column').value)], $('date-format').value);
        const payee = statementPayee(row[Number($('payee-column').value)]);
        const amount_cents = statementAmount(row, mode);
        if (!amount_cents) throw new Error('Amount is zero.');
        const key = [date, payee.normalize('NFKC').toLowerCase().replace(/\s+/g, ' '), amount_cents].join('\u0000');
        const occurrence = (occurrences.get(key) || 0) + 1;
        occurrences.set(key, occurrence);
        return { account_id, date, payee, amount_cents, occurrence };
      } catch (exception) {
        throw new Error('Statement row ' + (index + 2) + ': ' + exception.message);
      }
    });
    if (preview.length > previewLimit) throw new Error('Use a statement with at most ' + previewLimit + ' transactions.');
    renderPreview();
  } catch (exception) {
    error.textContent = exception.message;
  }
});

$('save-import').addEventListener('click', async event => {
  const button = event.currentTarget;
  const error = $('import-error');
  button.disabled = true;
  error.textContent = '';
  try {
    const selected = preview.filter(row => row.control.include.checked);
    if (!selected.length) throw new Error('Select at least one transaction to save.');
    const rows = await Promise.all(selected.map(async row => ({
      account_id: row.account_id,
      source_id: await sourceId(row, row.occurrence),
      date: row.date,
      payee: row.payee,
      amount_cents: row.amount_cents,
      splits: classification(row, row.control.choice.value, row.control.load.value, row.control.fee.value),
    })));
    await saveRows(rows, $('import-dialog'));
  } catch (exception) {
    error.textContent = exception.message;
  } finally {
    button.disabled = false;
  }
});

$('open-manual').disabled = true;
$('open-import').disabled = true;
$('status').textContent = 'Loading ledger…';
refresh().catch(error => {
  $('status').textContent = error.message;
  if (/sign-in/.test(error.message)) {
    const link = element('a', 'Sign in');
    link.href = '/api/ledger';
    $('status').append(' ', link);
  }
});

$('month-filter').addEventListener('change', () => {
  refresh().catch(error => { $('status').textContent = error.message; });
});

for (const id of ['pdf-issuer', 'pdf-start', 'pdf-end']) {
  $(id).addEventListener('change', () => {
    clearPreview();
    $('mapping').hidden = true;
    statement = [];
  });
}

$('read-pdf').addEventListener('click', async () => {
  const file = $('import-file').files[0];
  if (!file) return;
  const inputs = ['pdf-issuer', 'pdf-start', 'pdf-end'];
  const values = inputs.map(id => $(id).value);
  const button = $('read-pdf');
  clearPreview();
  $('mapping').hidden = true;
  $('import-error').textContent = '';
  button.disabled = true;
  try {
    const { readPdfStatement } = await import('./pdf-statement.js');
    const parsed = await readPdfStatement(file, ...values);
    if ($('import-file').files[0] !== file || inputs.some((id, index) => $(id).value !== values[index])) return;
    statement = parsed.rows;
    $('pdf-issuer').value = parsed.issuer;
    $('pdf-start').value = parsed.start;
    $('pdf-end').value = parsed.end;
    $('import-account').value = {amex:'amex', scotia:'scotia-credit', td:'td-credit'}[parsed.issuer];
    $('date-format').value = 'ymd';
    $('flip-sign').checked = false;
    configureMapping();
    $('import-form').requestSubmit();
  } catch (error) {
    $('import-error').textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

$('ai-categories').addEventListener('click', async () => {
  const button = $('ai-categories');
  const candidates = preview.filter(row => row.control.include.checked && row.control.choice.value === 'Uncategorized');
  if (!candidates.length) return;
  button.disabled = true;
  try {
    const merchants = [...new Set(candidates.map(row => row.payee.replace(/\d{4,}/g, '').trim()).filter(Boolean))];
    const suggestions = new Map();
    for (let index = 0; index < merchants.length; index += 40) {
      const batch = merchants.slice(index, index + 40);
      const result = await api('POST', {classification: batch});
      batch.forEach((merchant, i) => suggestions.set(merchant, result.categories[i]));
    }
    for (const row of candidates) {
      const choice = row.control.choice;
      const category = suggestions.get(row.payee.replace(/\d{4,}/g, '').trim());
      if (choice.value === 'Uncategorized' && categories.includes(category)) choice.value = category;
    }
  } catch {
    $('import-error').textContent = 'AI suggestions are unavailable. You can still review and save the statement.';
  } finally {
    button.disabled = false;
  }
});
