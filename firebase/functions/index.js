// Pluminus family book: phone notifications.
// Each member's phone saves fam/{fid}/tok/{uid} = { token, nt, nl, lang, loc, cur, tz, tpl }.
//   nt: 'all' | 'big' (only amounts >= nl) | 'day' (one summary at 20:00 local time) | 'off'
//   tpl: notification texts in the member's own language (from the app)
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions } = require('firebase-functions/v2');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

const REGION = process.env.PLUMINUS_REGION || 'europe-west1';
setGlobalOptions({ region: REGION, maxInstances: 5, memory: '256MiB' });
initializeApp();
const db = getFirestore();

const money = (n, t) => {
  try { return new Intl.NumberFormat(t.loc || 'en-US', { style: 'currency', currency: t.cur || 'USD' }).format(n); }
  catch (e) { return String(n); }
};
const tpl = (t, k, fb) => ((t.tpl && typeof t.tpl[k] === 'string' && t.tpl[k]) || fb);
const clip = s => String(s || '').slice(0, 160);

// Tokens of current members of a family (optionally only some members)
async function tokens(fid, filter) {
  const fam = await db.doc('fam/' + fid).get();
  if (!fam.exists) return [];
  const members = fam.get('members') || {};
  const snap = await db.collection('fam/' + fid + '/tok').get();
  return snap.docs
    .map(d => ({ uid: d.id, ref: d.ref, ...d.data() }))
    .filter(t => t.token && members[t.uid] && (!filter || filter(t, fam)));
}

async function send(list, make) {
  const msgs = [], refs = [];
  for (const t of list) {
    const body = make(t);
    if (!body) continue;
    msgs.push({
      token: t.token,
      notification: { title: 'Pluminus', body: clip(body) },
      android: { priority: 'high', notification: { channelId: 'family', icon: 'ic_stat_pluminus', color: '#1FA15A' } }
    });
    refs.push(t.ref);
  }
  if (!msgs.length) return;
  const res = await getMessaging().sendEach(msgs);
  // Forget tokens of phones that uninstalled the app
  await Promise.all(res.responses.map((r, i) => {
    const c = r.error && r.error.code;
    if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') return refs[i].delete();
    return null;
  }));
}

// New entry -> other members
exports.onEntry = onDocumentCreated('fam/{fid}/e/{id}', async ev => {
  const x = ev.data && ev.data.data();
  if (!x || !x.by || !(x.amount > 0)) return;
  const list = await tokens(ev.params.fid, t => t.uid !== x.by.u
    && (t.nt || 'all') !== 'off' && t.nt !== 'day'
    && !(t.nt === 'big' && x.amount < (+t.nl || 0)));
  await send(list, t => {
    const head = tpl(t, x.type === '+' ? 'i' : 'e', x.type === '+' ? '{n} added income' : '{n} added an expense').replace('{n}', x.by.n || '?');
    return head + ': ' + (x.desc || x.cn || '') + ' · ' + money(x.amount, t);
  });
});

// Join request -> founder
exports.onFamily = onDocumentUpdated('fam/{fid}', async ev => {
  const before = (ev.data.before.data() || {}).req || {};
  const after = ev.data.after.data() || {};
  const added = Object.keys(after.req || {}).filter(u => !before[u]);
  if (!added.length || !after.owner) return;
  const list = await tokens(ev.params.fid, t => t.uid === after.owner && t.nt !== 'off');
  for (const u of added) {
    await send(list, t => tpl(t, 'j', '{n} wants to join').replace('{n}', (after.req[u] || {}).n || '?'));
  }
});

// Change request (edit/delete someone else's entry) -> founder
exports.onChangeRequest = onDocumentCreated('fam/{fid}/cr/{id}', async ev => {
  const x = ev.data && ev.data.data();
  if (!x || !x.by) return;
  const list = await tokens(ev.params.fid, (t, fam) => t.uid === fam.get('owner') && t.uid !== x.by.u && t.nt !== 'off');
  await send(list, t => {
    const o = x.old || {};
    const head = tpl(t, x.op === 'del' ? 'cd' : 'ce', '{n} wants to change an entry').replace('{n}', x.by.n || '?');
    return head + ': ' + (o.desc || o.cn || '') + ' ' + (o.type === '+' ? '+' : '−') + money(o.amount || 0, t);
  });
});

// Daily summary at 20:00 local time for members who chose 'day'
exports.dailySummary = onSchedule({ schedule: '0 * * * *', timeZone: 'UTC' }, async () => {
  const now = Date.now();
  const snap = await db.collectionGroup('tok').where('nt', '==', 'day').get();
  for (const d of snap.docs) {
    const t = { uid: d.id, ref: d.ref, ...d.data() };
    const local = new Date(now + (+t.tz || 0) * 60000);
    if (local.getUTCHours() !== 20 || !t.token) continue;
    const famRef = d.ref.parent.parent;
    const fam = await famRef.get();
    if (!fam.exists || !(fam.get('members') || {})[t.uid]) continue;
    const es = await famRef.collection('e').where('ts', '>=', now - 864e5).get();
    const k = es.docs.filter(e => ((e.get('by') || {}).u) !== t.uid).length;
    if (k) await send([t], () => tpl(t, 'd', '{k} new entries in the family book today').replace('{k}', k));
  }
});
