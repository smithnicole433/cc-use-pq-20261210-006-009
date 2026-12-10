import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openJournal } from '../journal/store.js';
import { groupDetail, groupMonths, listGroups } from '../settlement/group.js';
import { budgetCheck } from '../settlement/statistics.js';
import { details, statement } from '../journal/statement.js';
import { quote } from '../settlement/subsidy.js';

const timestamp = '2026-12-10T10:00:00.000Z';
const clock = () => new Date(timestamp);
const APP = { county: 'field', product: 'evenly', policy: 'reopen', use: 'upgrade',
  first: '2027-01', term: 24, amount: 12000000 };

function groupData(over = {}) {
  return { county: 'field', title: '两家二十四期团组', operator: '窗口登记员',
    members: [
      { merchant: '溪岸杂货铺', operator: '何工', application: { ...APP } },
      { merchant: '桥南百货', operator: '梁工', application: { ...APP } },
    ], ...over };
}

function open(t) {
  const store = openJournal(':memory:', clock);
  t.after(() => store.close());
  return store;
}

function create(store, key = 'group-create-001', data) {
  return store.perform('group-create', key, data ?? groupData());
}

function view(store, id = 1) {
  return groupDetail(store.snapshot(), id).group;
}

function fiscalOffsets(group, memberId) {
  const member = group.members.find(row => row.id === memberId);
  return Object.fromEntries(member.batch.years.map(row => [row.year, row.offset]));
}

function confirmQuote(store, id, key, status = 'confirmed') {
  const row = store.snapshot().quotes[id - 1];
  return store.perform('conclude', key, { id, certificate: row.certificate, status,
    operator: '复核员', note: '账册测试办理' });
}

test('团组比选按登记次序把两个年度池分给两家 24 期门店，并给出年度可抵与未确认', t => {
  const store = open(t);
  const receipt = create(store);
  assert.equal(receipt.revision, 1);
  assert.deepEqual(receipt.result.order, ['m1', 'm2']);
  const group = view(store);
  assert.equal(group.status, 'todo');
  assert.equal(group.nextId, 'm1');
  assert.deepEqual(fiscalOffsets(group, 'm1'), { 2027: 126000, 2028: 65520 });
  assert.deepEqual(fiscalOffsets(group, 'm2'), { 2027: 124000, 2028: 65520 });
  for (const member of group.members) {
    assert.equal(member.account.status, 'pending');
    for (const year of member.account.years) {
      assert.equal(year.confirmed, 0);
      assert.equal(year.unconfirmed, year.deductible);
    }
    assert.equal(member.changes.length, 0);
  }
  const months = groupMonths(store.snapshot(), 1, 'm1');
  assert.equal(months.source, 'batch');
  assert.equal(months.months.length, 24);
  assert.equal(months.months[0].month, '2027-01');
  assert.equal(months.months.at(-1).month, '2028-12');
  const listed = listGroups(store.snapshot());
  assert.equal(listed.length, 1);
  assert.equal(listed[0].reconsent, 0);
  // 比选只是规划：账册没有任何报价占用，年度池守恒
  const stats = budgetCheck(store.snapshot());
  assert.equal(stats.reserved, 0);
  assert.equal(stats.confirmed, 0);
  assert.equal(stats.ceiling, stats.available);
});

test('登记新的组内优先次序会重算批次，次序只影响本组分配', t => {
  const store = open(t);
  create(store);
  store.perform('group-order', 'group-order-001', { id: 1, order: ['m2', 'm1'] });
  let group = view(store);
  assert.deepEqual(group.order, ['m2', 'm1']);
  assert.equal(group.nextId, 'm2');
  assert.deepEqual(fiscalOffsets(group, 'm2'), { 2027: 126000, 2028: 65520 });
  assert.deepEqual(fiscalOffsets(group, 'm1'), { 2027: 124000, 2028: 65520 });
  // 普通测算完全不读团组次序，仍按空账册独立计算
  const ordinary = quote(store.snapshot(), APP);
  assert.equal(ordinary.total.offset, 191520);
  assert.throws(() => store.perform('group-order', 'group-order-bad', { id: 1, order: ['m1'] }),
    { code: 'order', status: 400 });
});

test('团组校验至少两笔跨年且同县，成员改额后未受理份额重新比选', t => {
  const store = open(t);
  assert.throws(() => create(store, 'group-create-solo', groupData({ members: [
    { merchant: '单店', application: { ...APP } } ] })), { code: 'group' });
  assert.throws(() => create(store, 'group-create-year', groupData({ members: [
    { merchant: '甲', application: { ...APP, term: 6 } },
    { merchant: '乙', application: { ...APP } } ] })), { code: 'cross-year' });
  assert.throws(() => create(store, 'group-create-county', groupData({ members: [
    { merchant: '甲', application: { ...APP } },
    { merchant: '乙', application: { ...APP, county: 'brook' } } ] })), { code: 'county' });

  create(store);
  const changed = store.perform('group-update', 'group-update-01', { id: 1, member: 'm2',
    application: { ...APP, amount: 10000000 } });
  assert.equal(changed.result.comparison.revision, 2);
  const group = view(store);
  const m2 = group.members.find(member => member.id === 'm2');
  // m1 仍按 1200 万优先占 2027 年度上限 126000；改额后的 m2 在次序测算下只能拿到余池 124000，
  // 2028 年按 1000 万本金的真实贴息 54600 计入。
  assert.deepEqual(m2.batch.years.map(row => [row.year, row.offset]),
    [['2027', 124000], ['2028', 54600]]);
  assert.equal(m2.batch.totalOffset, 178600);
  assert.notEqual(m2.batch.totalOffset, 189520);

  // m1 受理后不能再改写条款
  store.perform('group-accept', 'group-accept-m1', { id: 1, member: 'm1' });
  assert.throws(() => store.perform('group-update', 'group-update-locked',
    { id: 1, member: 'm1', application: { ...APP, amount: 1 } }), { code: 'locked', status: 409 });
});

test('退出未受理成员只移除规划；退出已预留成员释放其全部未确认份额并保留凭据', t => {
  const store = open(t);
  create(store);
  const exitPending = store.perform('group-exit', 'group-exit-pend', { id: 1, member: 'm2' });
  assert.equal(exitPending.result.released, null);
  let group = view(store);
  assert.deepEqual(group.order, ['m1']);
  assert.equal(group.counts.exited, 1);
  assert.equal(group.nextId, 'm1');
  assert.equal(budgetCheck(store.snapshot()).reserved, 0);

  // 重新建一个团组走“受理预留后退出”
  create(store, 'group-create-002', groupData());
  const accept = store.perform('group-accept', 'group-accept-x1', { id: 2, member: 'm1' });
  const quoteId = accept.result.quote.id;
  assert.equal(quoteId, 1);
  const held = store.snapshot().quotes[0];
  assert.equal(held.status, 'reserved');
  const exitHeld = store.perform('group-exit', 'group-exit-held', { id: 2, member: 'm1',
    operator: '退出经办', note: '门店放弃' });
  assert.equal(exitHeld.result.released.amount, held.total.offset);
  const cancelled = store.snapshot().quotes[0];
  assert.equal(cancelled.status, 'cancelled');
  // 凭据仍可按原内容查验，CSV 与明细不被退出改写
  assert.equal(statement(cancelled), statement(held));
  const detail = details(cancelled);
  assert.equal(detail.certificate, held.certificate);
  const group2 = view(store, 2);
  const m1 = group2.members.find(member => member.id === 'm1');
  assert.equal(m1.account.status, 'cancelled');
  assert.equal(m1.account.total, 0);
  assert.deepEqual(m1.account.years.every(year => year.confirmed === 0 && year.unconfirmed === 0), true);
  assert.deepEqual(group2.order, ['m2']);
});

test('已确认门店退出被拒绝，原凭据与其他财年承诺继续有效', t => {
  const store = open(t);
  create(store);
  store.perform('group-accept', 'group-accept-c1', { id: 1, member: 'm1' });
  confirmQuote(store, 1, 'confirm-q1-001');
  const before = store.snapshot().quotes[0];
  assert.throws(() => store.perform('group-exit', 'group-exit-conf', { id: 1, member: 'm1' }),
    error => error.code === 'confirmed-locked' && error.status === 409 &&
      error.detail.certificate === before.certificate);
  const after = store.snapshot().quotes[0];
  assert.equal(after.status, 'confirmed');
  assert.equal(after.certificate, before.certificate);
  assert.equal(statement(after), statement(before));
  const group = view(store);
  const m1 = group.members.find(member => member.id === 'm1');
  assert.equal(m1.account.status, 'confirmed');
  assert.deepEqual(m1.account.years.map(year => [year.year, year.confirmed, year.unconfirmed]),
    [['2027', 126000, 0], ['2028', 65520, 0]]);
});

test('普通申请介入一个财年后，正式受理可辨认须重新同意的安排；重比选后逐笔办结且旧凭据不变', t => {
  const store = open(t);
  create(store);
  // m1 按批次受理并确认（第一份凭据）
  store.perform('group-accept', 'group-accept-a1', { id: 1, member: 'm1', operator: '何工' });
  confirmQuote(store, 1, 'confirm-a1-001');
  const certA = store.snapshot().quotes[0].certificate;
  const csvA = statement(store.snapshot().quotes[0]);

  // 普通申请（与团组无关的单店路径）在两次确认之间占用 2027 剩余额度
  const ordinary = quote(store.snapshot(), APP);
  store.perform('reserve', 'ordinary-res-01', { application: APP, stamp: ordinary.stamp,
    merchant: '港口副食行', operator: '普工' });
  confirmQuote(store, 2, 'confirm-o2-001');

  const revisionBeforeBlock = store.snapshot().revision;
  assert.throws(() => store.perform('group-accept', 'group-accept-b1', { id: 1, member: 'm2' }),
    error => {
      assert.equal(error.code, 'reconsent');
      assert.equal(error.status, 409);
      assert.equal(error.detail.target, 'm2');
      assert.equal(error.detail.members.length, 1);
      assert.deepEqual(error.detail.members[0].changes,
        [{ year: '2027', shown: 124000, now: 0, delta: -124000 }]);
      return true;
    });
  // 被拒请求不产生修订、不生成报价、不追加事件
  assert.equal(store.snapshot().revision, revisionBeforeBlock);
  assert.equal(store.snapshot().quotes.length, 2);
  assert.equal(store.snapshot().groups[0].events.length, 2);
  assert.equal(view(store).drift[0].id, 'm2');

  // 重新比选：批次更新为当前现实，漂移消除
  const recompare = store.perform('group-recompare', 'group-recomp-1', { id: 1 });
  assert.equal(recompare.result.changed[0].id, 'm2');
  const refreshed = view(store);
  assert.equal(refreshed.drift.length, 0);
  assert.deepEqual(fiscalOffsets(refreshed, 'm2'), { 2027: 0, 2028: 65520 });
  assert.equal(refreshed.nextId, 'm2');

  // 按新批次受理 m2 并确认
  store.perform('group-accept', 'group-accept-b2', { id: 1, member: 'm2' });
  assert.equal(store.snapshot().quotes.length, 3);
  confirmQuote(store, 3, 'confirm-b3-001');
  const finalGroup = view(store);
  assert.equal(finalGroup.status, 'done');
  assert.equal(finalGroup.nextId, null);
  assert.deepEqual(finalGroup.counts, { total: 2, pending: 0, held: 0, confirmed: 2, exited: 0 });

  // 其他财年已兑现承诺与已开出凭据继续有效：m1 凭据逐字不变
  const d1 = details(store.snapshot().quotes[0]);
  assert.equal(d1.certificate, certA);
  assert.equal(statement(store.snapshot().quotes[0]), csvA);
  assert.equal(d1.fiscal.find(row => row.year === '2027').offset, 126000);
  assert.equal(d1.fiscal.find(row => row.year === '2028').offset, 65520);
  // m2 新凭据体现重新同意后的年度结果
  const d3 = details(store.snapshot().quotes[2]);
  assert.equal(d3.fiscal.find(row => row.year === '2027').offset, 0);
  assert.equal(d3.fiscal.find(row => row.year === '2028').offset, 65520);
  // 全账册守恒
  const stats = budgetCheck(store.snapshot());
  assert.equal(stats.reserved, 0);
  assert.equal(stats.confirmed, 126000 + 65520 + 124000 + 65520 + 0 + 65520);
  assert.equal(stats.ceiling, stats.available + stats.confirmed);
});

test('组内次序不能跨组或作为全县排队：第二团组独立比选，普通预留不受影响', t => {
  const store = open(t);
  create(store, 'group-one-0001', groupData());
  store.perform('group-order', 'group-order-2', { id: 1, order: ['m2', 'm1'] });
  create(store, 'group-two-0001', groupData({ county: 'brook',
    members: [
      { merchant: '溪桥甲店', application: { ...APP, county: 'brook' } },
      { merchant: '溪桥乙店', application: { ...APP, county: 'brook' } },
    ] }));
  const g2 = view(store, 2);
  // 溪桥县池更大，第二组按自己的次序两家都拿到年度上限，不受第一组次序影响
  assert.deepEqual(fiscalOffsets(g2, 'm1'), { 2027: 126000, 2028: 65520 });
  assert.deepEqual(fiscalOffsets(g2, 'm2'), { 2027: 126000, 2028: 65520 });
  // 普通申请与任何团组次序无关
  const plain = quote(store.snapshot(), { ...APP, county: 'brook' });
  assert.equal(plain.pools['2027'].ceiling, 400000);
});

test('团组办理号幂等重放，同号不同请求被拒绝，重启后团组与校验完整', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'county-group-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'group.db');
  const first = openJournal(path, clock);
  const saved = first.perform('group-create', 'group-persist-01', groupData());
  first.perform('group-accept', 'group-persist-a', { id: 1, member: 'm1' });
  const archived = first.snapshot();
  first.close();

  const later = openJournal(path, clock);
  t.after(() => later.close());
  const replay = later.perform('group-create', 'group-persist-01', groupData());
  assert.deepEqual(replay, { ...saved, replayed: true });
  assert.throws(() => later.perform('group-create', 'group-persist-01',
    groupData({ title: '不同团组' })), { code: 'key', status: 409 });
  assert.deepEqual(later.snapshot(), archived);
  const group = groupDetail(later.snapshot(), 1).group;
  assert.equal(group.members[0].account.quoteId, 1);
  assert.equal(group.status, 'processing');
});
