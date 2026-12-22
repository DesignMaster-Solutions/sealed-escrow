// Browser end-to-end check for ?local. Paste into the page (or `browse js`) with `npm run chain` and a local deploy up.
// Drives the DOM only: fund, open, reveal per role, deliver, pay, short deposit, script link refused,
// then collect after a silent client and refund after a missed deadline (the local node's clock is moved forward).
const $ = (s) => document.querySelector(s);
const until = async (what, fn, ms = 25000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timeout: ${what} | msg: ${$('#msg').textContent}`);
    await new Promise((r) => setTimeout(r, 60));
  }
};
const button = (text) => [...document.querySelectorAll('#job button')].find((b) => b.textContent === text);
const msg = (re) => until(String(re), () => re.test($('#msg').textContent) && $('#msg').textContent);
const role = async (name) => {
  const o = [...$('#role').options].find((x) => x.text === name);
  $('#role').value = o.value;
  $('#role').dispatchEvent(new Event('change'));
  await new Promise((r) => setTimeout(r, 700));
};
const mine = () => [...document.querySelectorAll('#job .pair > div:first-child dd')].map((d) => d.textContent);
const openLines = async () => {
  (await until('Open my lines', () => button('Open my lines'))).click();
  return until('lines', () => mine().some((t) => /cUSDC/.test(t)) && !$('#msg').textContent && mine());
};
const balance = async () => {
  $('#reveal').click();
  return until('balance', () => /cUSDC/.test($('#bal').textContent) && $('#bal').textContent);
};
const number = (t) => parseFloat(t.replace(/,/g, ''));
const rpc = async (method, params = []) => {
  const r = await fetch('http://127.0.0.1:8545', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const { error, result } = await r.json();
  if (error) throw new Error(`${method}: ${error.message}`);
  return result;
};
// Moves the node's clock past the deadline or the review window and shows the job again.
const oneDayLater = async (job) => {
  await rpc('evm_increaseTime', [86401]);
  await rpc('evm_mine');
  $('#jobForm').elements.id.value = job;
  $('#job').replaceChildren();
  $('#jobForm [type=submit]').click();
  await until('job shown', () => $('#job dl'));
};
const openFunded = async () => {
  $('#fund').click();
  await until('funded', () => /cUSDC/.test($('#bal').textContent));
  $('#openForm').elements.days.value = 1;
  $('#openForm').elements.review.value = 1;
  $('#openForm [type=submit]').click();
  return (await msg(/is open and holds/)).match(/Job (\d+)/)[1];
};
const out = [];
const check = (name, got, want) =>
  out.push(`${JSON.stringify(got) === JSON.stringify(want) ? 'ok  ' : 'FAIL'} ${name}: ${JSON.stringify(got)}`);

try {
  await role('client');
  $('#fund').click();
  await until('funded', () => /cUSDC/.test($('#bal').textContent));
  const start = number($('#bal').textContent);
  check('funded at least 1,000', start >= 1000, true);
  await role('freelancer');
  const before = number(await balance());

  await role('client');
  $('#openForm [type=submit]').click();
  const opened = await msg(/is open and holds/);
  check(
    'open',
    opened.replace(/Job \d+/, 'Job N'),
    'Job N is open and holds 1,000 cUSDC. Only you, the freelancer and the agency can read their lines.',
  );
  check('client reads both lines', await openLines(), ['900 cUSDC', '100 cUSDC']);
  check(
    'public side shows no amount',
    /900|1,000|\b100\b/.test($('#job .pair > div:last-child dl').innerText.replace(/0x[0-9a-f]{64}/g, '')),
    false,
  );
  await role('freelancer');
  check('freelancer reads only the share', await openLines(), ['900 cUSDC', 'sealed, not yours']);
  await role('agency');
  check('agency reads only the fee', await openLines(), ['sealed, not yours', '100 cUSDC']);
  await role('outsider');
  check('outsider has no button', document.querySelectorAll('#job button').length, 0);

  await role('freelancer');
  $('#job input[type=url]').value = 'javascript:alert(1)';
  button('Deliver').click();
  check('script link refused', await msg(/https link/), 'Paste an https link to the delivery.');
  $('#job input[type=url]').value = 'https://example.com/delivery.zip';
  button('Deliver').click();
  await msg(/^Delivered/);
  check('freelancer cannot collect yet', !!button('Collect my share'), false);
  await role('client');
  (await until('pay', () => button('Accept and pay'))).click();
  await msg(/^Paid/);
  await role('freelancer');
  check('freelancer received', number(await balance()) - before, 900);

  await role('outsider'); // holds nothing: the job opens empty and the page must say so
  $('#openForm [type=submit]').click();
  check('short deposit is reported', /opened empty/.test(await msg(/opened empty|is open and holds/)), true);

  await role('freelancer');
  const beforeClaim = number(await balance());
  await role('client');
  const silent = await openFunded();
  await role('freelancer');
  $('#job input[type=url]').value = 'https://example.com/delivery.zip';
  button('Deliver').click();
  await msg(/^Delivered/);
  check('cannot collect inside the review window', !!button('Collect my share'), false);
  await oneDayLater(silent);
  button('Collect my share').click();
  check('collect after a silent client', await msg(/^Paid/), 'Paid. The client stayed silent past the review window.');
  check('freelancer collected', number(await balance()) - beforeClaim, 900);

  await role('client');
  const missed = await openFunded();
  const locked = number(await balance());
  check('no refund before the deadline', !!button('Refund me'), false);
  await oneDayLater(missed);
  button('Refund me').click();
  await msg(/^Refunded/);
  check('client got share and fee back', number(await balance()) - locked, 1000);
  await role('freelancer');
  check('nothing left to deliver after the refund', !!button('Deliver'), false);
  await role('client');
} catch (e) {
  out.push(`FAIL ${e.message}`);
}
return out.join('\n');
