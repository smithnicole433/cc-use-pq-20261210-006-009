import assert from 'node:assert/strict';
import { quote } from '../settlement/subsidy.js';

// 两家门店各 24 期（2027-01 至 2028-12），共同竞争田港县 2027/2028 两个年度池。
const APP = { county: 'field', product: 'evenly', policy: 'reopen', use: 'upgrade',
  first: '2027-01', term: 24, amount: 12000000 };

async function postApi(page, origin, path, request, data) {
  const response = await page.request.post(origin + '/api/' + path, { data: { request, data } });
  return { status: response.status(), data: await response.json() };
}

async function apiJson(page, origin, path) {
  const response = await page.request.get(origin + '/api/' + path);
  return { status: response.status(), data: await response.json() };
}

async function yearCells(page, member, year) {
  return page.locator(`[data-member="${member}"] [data-account-year="${year}"] td`)
    .evaluateAll(cells => cells.map(cell => cell.textContent.replace(/\s+/g, ' ').trim()));
}

function timelineOf(page) {
  return page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => new URL(entry.name).pathname.startsWith('/api/'))
    .map(entry => ({ path: new URL(entry.name).pathname,
      start: Math.round(entry.startTime), end: Math.round(entry.responseEnd),
      transfer: entry.transferSize, body: entry.encodedBodySize })));
}

/**
 * 窄屏真实生产路径：
 * 冷启动打开待办团组 → 读清两家各年度可抵/未确认 → 展开 m1 期次 →
 * 按序受理并确认 m1 → 普通申请 UI 介入并确认（占用 m2 批次所剩 2027 额度）→
 * m2 正式受理被辨认须重新同意 → 重新比选 → m2 受理、确认 → 原凭据仍可查验。
 */
export async function groupRace(page, origin, phase) {
  const calls = [];
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path.startsWith('/api/')) calls.push({ method: response.request().method(), path, status: response.status() });
  });

  const seeded = await postApi(page, origin, 'group-create', 'group-race-create-01', {
    county: 'field', title: '同日两家二十四期团组', operator: '窗口登记员',
    members: [
      { merchant: '溪岸杂货铺', operator: '何工', application: APP },
      { merchant: '桥南百货', operator: '梁工', application: { ...APP } },
    ],
  });
  assert.equal(seeded.status, 201, JSON.stringify(seeded.data));
  assert.equal(seeded.data.result.id, 1);
  assert.deepEqual(seeded.data.result.order, ['m1', 'm2']);

  await page.goto(origin + '/?view=group&id=1');
  await phase('group', 'cold-group');
  await page.locator('[data-group-ready="true"]').waitFor();
  await page.locator('[data-member="m2"]').waitFor();

  const summary = await page.evaluate(() => ({
    status: document.querySelector('[data-group-id="1"]')?.dataset.groupStatus,
    m1: document.querySelector('[data-member="m1"]')?.dataset.status,
    m2: document.querySelector('[data-member="m2"]')?.dataset.status,
    acceptM1Text: document.querySelector('[data-accept="m1"]')?.textContent.trim(),
    acceptM1Disabled: document.querySelector('[data-accept="m1"]')?.disabled ?? null,
    m2AcceptPresent: Boolean(document.querySelector('[data-accept="m2"]')),
    waitOrder: document.querySelector('[data-wait-order]')?.dataset.waitOrder ?? null,
    priority: document.querySelector('[data-priority]')?.dataset.priority,
  }));
  assert.equal(summary.status, 'todo');
  assert.equal(summary.m1, 'pending');
  assert.equal(summary.m2, 'pending');
  assert.equal(summary.priority, 'm1,m2');
  assert.match(summary.acceptM1Text, /正式受理/);
  assert.equal(summary.acceptM1Disabled, false);
  assert.equal(summary.m2AcceptPresent, false);
  assert.equal(summary.waitOrder, 'm1');

  const m1_2027 = await yearCells(page, 'm1', '2027');
  const m1_2028 = await yearCells(page, 'm1', '2028');
  const m2_2027 = await yearCells(page, 'm2', '2027');
  const m2_2028 = await yearCells(page, 'm2', '2028');
  // 列：年度 / 批次可抵 / 当前可抵 / 已确认 / 尚未确认
  assert.deepEqual(m1_2027.slice(1), ['¥1,260.00', '¥1,260.00', '¥0.00', '¥1,260.00']);
  assert.deepEqual(m1_2028.slice(1), ['¥655.20', '¥655.20', '¥0.00', '¥655.20']);
  assert.deepEqual(m2_2027.slice(1), ['¥1,240.00', '¥1,240.00', '¥0.00', '¥1,240.00']);
  assert.deepEqual(m2_2028.slice(1), ['¥655.20', '¥655.20', '¥0.00', '¥655.20']);
  await phase('group', 'readable');

  // 展开一家店的 24 期（懒请求 /api/group-months）
  await page.locator('[data-expand="m1"]').click();
  await page.locator('[data-member-months="m1"] [data-month="2028-12"]').waitFor();
  assert.equal(await page.locator('[data-member-months="m1"] [data-month]').count(), 24);
  assert.match(await page.locator('[data-months-source]').textContent(), /团组比选批次/);
  await phase('group', 'expand-m1');

  // 按优先次序正式受理 m1；确认与签发仍走原凭据页（同一 certificate / conclude 流程）
  await page.locator('[data-accept="m1"]').click();
  await page.locator('[data-member="m1"][data-status="reserved"]').waitFor();
  await phase('group', 'accept-m1');
  await page.locator('[data-member="m1"] a[href*="view=history"]').first().click();
  await page.locator('[data-work="history"]').waitFor();
  await page.getByLabel('复核人').fill('卫工');
  await page.getByLabel('办理说明').fill('优先第一家核对确认');
  await page.getByRole('button', { name: '办理预留', exact: true }).click();
  await page.locator('[data-certificate][data-state="confirmed"]').waitFor();
  const certA = await page.locator('[data-certificate]').first().getAttribute('data-certificate');
  assert.ok(/^[0-9a-f]{64}$/.test(certA));
  await phase('history', 'confirm-m1');

  // 普通申请走真实测算 UI 介入：田港县、同样 24 期、12 万元，确认后占用 m2 批次所剩的 2027 额度
  await page.getByRole('link', { name: '融资测算', exact: true }).click();
  await page.locator('[data-work="estimate"]').waitFor();
  await page.getByLabel('县域').selectOption('field');
  await page.getByLabel('借款金额（元）').fill('120000');
  await page.getByLabel('贷款月数').fill('24');
  await page.getByLabel('首期').fill('2027-01');
  await page.getByRole('button', { name: '对比两种安排', exact: true }).click();
  await page.locator('[data-compared]').waitFor();
  assert.equal(Number(await page.locator('[data-option="主方案"] [data-offset]').getAttribute('data-offset')), 189520);
  await page.getByLabel('门店名称').fill('港口副食行');
  await page.getByLabel('办理人', { exact: true }).fill('普工');
  await page.getByRole('button', { name: '预留贴息', exact: true }).click();
  await page.locator('[data-work="history"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'), '2');
  await phase('history', 'ordinary-reserved');
  await page.getByLabel('办理结果').selectOption('confirmed');
  await page.getByLabel('复核人').fill('卫工');
  await page.getByLabel('办理说明').fill('普通申请介入占用2027财年余量');
  await page.getByRole('button', { name: '办理预留', exact: true }).click();
  await page.locator('[data-certificate][data-state="confirmed"]').waitFor();
  await phase('history', 'ordinary-confirmed');

  // 回到团组详情（SPA），辨认须重新同意的安排
  await page.getByRole('link', { name: '团组比选', exact: true }).click();
  await page.locator('[data-work="groups"]').waitFor();
  await page.getByRole('link', { name: '打开团组', exact: true }).click();
  await page.locator('[data-work="group"]').waitFor();
  await page.locator('[data-reconsent="m2"]').waitFor();
  const reconsentText = await page.locator('[data-reconsent-member="m2"]').textContent();
  assert.match(reconsentText, /2027 财年 ¥1,240\.00 → ¥0\.00/);
  assert.match(await page.locator('[data-member="m2"] [data-drift-year="2027"]').textContent(), /1,240\.00.*0\.00/);
  await phase('group', 'drift-visible');

  // 当前团组确认（m2 正式受理）的请求时序：必须先得到 409 reconsent 并指名 m2
  const blocked = page.waitForResponse(response =>
    response.url().includes('/api/group-accept') && response.request().method() === 'POST' && response.status() === 409);
  await page.locator('[data-accept="m2"]').click();
  const blockedResponse = await blocked;
  const blockedBody = await blockedResponse.json();
  assert.equal(blockedBody.code, 'reconsent');
  assert.equal(blockedBody.detail.target, 'm2');
  assert.equal(blockedBody.detail.members.length, 1);
  assert.equal(blockedBody.detail.members[0].id, 'm2');
  assert.deepEqual(blockedBody.detail.members[0].changes,
    [{ year: '2027', shown: 124000, now: 0, delta: -124000 }]);
  await page.locator('[data-reconsent="m2"]').waitFor();
  await phase('group', 'group-confirm-blocked');

  // 重新比选后批次更新，m2 可继续受理
  await page.locator('[data-recompare-button]').click();
  await page.locator('[data-reconsent]').waitFor({ state: 'detached' });
  await page.locator('[data-accept="m2"]').waitFor();
  const afterRecompare = await apiJson(page, origin, 'group?id=1');
  const m2Batch = afterRecompare.data.group.members.find(member => member.id === 'm2').batch;
  assert.deepEqual(m2Batch.years.map(row => [row.year, row.offset]), [['2027', 0], ['2028', 65520]]);
  await phase('group', 'recompared');

  const accepted = page.waitForResponse(response =>
    response.url().includes('/api/group-accept') && response.request().method() === 'POST' && response.status() === 201);
  await page.locator('[data-accept="m2"]').click();
  const acceptedResponse = await accepted;
  assert.equal(acceptedResponse.status(), 201);
  await page.locator('[data-member="m2"][data-status="reserved"]').waitFor();
  await phase('group', 'accept-m2');
  await page.locator('[data-member="m2"] a[href*="view=history"]').first().click();
  await page.locator('[data-work="history"]').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('id'), '3');
  await page.getByLabel('复核人').fill('卫工');
  await page.getByLabel('办理说明').fill('重新同意后办理确认');
  await page.getByRole('button', { name: '办理预留', exact: true }).click();
  await page.locator('[data-certificate][data-state="confirmed"]').waitFor();
  await phase('history', 'confirm-m2');

  // 回到团组页，确认整组办结且两家凭据仍在卡片上可查验
  await page.getByRole('link', { name: '团组比选', exact: true }).click();
  await page.locator('[data-work="groups"]').waitFor();
  await page.getByRole('link', { name: '打开团组', exact: true }).click();
  await page.locator('[data-group-status="done"]').waitFor();
  assert.equal(await page.locator('[data-member="m1"] [data-certificate]').getAttribute('data-certificate'), certA);
  // 办结后每家店仍看得到自己被受理时的批次年度金额与已确认/未确认列
  const doneM1_2027 = await yearCells(page, 'm1', '2027');
  const doneM1_2028 = await yearCells(page, 'm1', '2028');
  const doneM2_2027 = await yearCells(page, 'm2', '2027');
  const doneM2_2028 = await yearCells(page, 'm2', '2028');
  assert.deepEqual(doneM1_2027.slice(1), ['¥1,260.00', '¥1,260.00', '¥1,260.00', '¥0.00']);
  assert.deepEqual(doneM1_2028.slice(1), ['¥655.20', '¥655.20', '¥655.20', '¥0.00']);
  assert.deepEqual(doneM2_2027.slice(1), ['¥0.00', '¥0.00', '¥0.00', '¥0.00']);
  assert.deepEqual(doneM2_2028.slice(1), ['¥655.20', '¥655.20', '¥655.20', '¥0.00']);
  await phase('group', 'final-done');

  // 原凭据查验：m1 的冻结额度不随后续冲突变化；m2 新凭据按重新比选结果签发
  const d1 = (await apiJson(page, origin, 'statement?id=1')).data;
  const d2 = (await apiJson(page, origin, 'statement?id=2')).data;
  const d3 = (await apiJson(page, origin, 'statement?id=3')).data;
  const fiscal = (row, year) => row.fiscal.find(item => item.year === year).offset;
  assert.equal(d1.status, 'confirmed');
  assert.equal(fiscal(d1, '2027'), 126000);
  assert.equal(fiscal(d1, '2028'), 65520);
  assert.equal(d1.certificate, certA);
  assert.equal(d2.merchant, '港口副食行');
  assert.equal(fiscal(d2, '2027'), 124000);
  assert.equal(fiscal(d2, '2028'), 65520);
  assert.equal(d3.status, 'confirmed');
  assert.equal(fiscal(d3, '2027'), 0);
  assert.equal(fiscal(d3, '2028'), 65520);
  const csv1 = await (await page.request.get(origin + '/api/csv?id=1')).text();
  assert.match(csv1, /溪岸杂货铺.*2027-01/);
  assert.match(csv1, /溪岸杂货铺.*2028-12/);

  // 已确认门店退出只能被拒绝，不能释放凭据
  const locked = await postApi(page, origin, 'group-exit', 'group-exit-locked-01', { id: 1, member: 'm1' });
  assert.equal(locked.status, 409);
  assert.equal(locked.data.code, 'confirmed-locked');
  const d1Again = (await apiJson(page, origin, 'statement?id=1')).data;
  assert.equal(d1Again.certificate, certA);

  const timeline = await timelineOf(page);
  const paths = timeline.map(row => row.path);
  // 请求时序关键顺序：冷读团组 → 展开期次 → m1 受理/确认 → 普通申请 → 回到团组 →
  // 被拒的团组确认 → 重新比选 → m2 受理/确认
  assert.ok(paths.includes('/api/group'));
  assert.ok(paths.indexOf('/api/group-months') < paths.indexOf('/api/group-accept'));
  const acceptIndexes = paths.map((path, i) => path === '/api/group-accept' ? i : -1).filter(i => i >= 0);
  assert.equal(acceptIndexes.length, 3); // m1 成功、m2 被拒、m2 成功
  assert.ok(paths.indexOf('/api/reserve') > acceptIndexes[0]);
  assert.ok(acceptIndexes[1] > paths.indexOf('/api/reserve'));
  assert.ok(paths.indexOf('/api/group-recompare') > acceptIndexes[1]);
  assert.ok(acceptIndexes[2] > paths.indexOf('/api/group-recompare'));
  assert.ok(paths.lastIndexOf('/api/conclude') > acceptIndexes[2]);

  return {
    merchants: ['溪岸杂货铺', '桥南百货', '港口副食行'],
    batch: { m1: { '2027': 126000, '2028': 65520 }, m2: { '2027': 124000, '2028': 65520 } },
    blockedChanges: blockedBody.detail.members[0].changes,
    certA, timeline, calls,
  };
}

/** 新建团组 UI、成员金额变化后重新比选、未受理成员退出释放零占用。 */
export async function groupManage(page, origin, phase) {
  await page.goto(origin + '/?view=groups');
  await phase('groups', 'list');
  assert.equal(await page.locator('[data-group-row]').count(), 0);
  await page.getByRole('link', { name: '登记新团组', exact: true }).click();
  await page.locator('[data-editors="2"]').waitFor();
  await phase('group-new', 'form');

  const e0 = page.locator('[data-editor="0"]');
  const e1 = page.locator('[data-editor="1"]');
  await e0.getByLabel('门店名称').fill('北塘日杂店');
  await e0.getByLabel('办理人').fill('窗口甲');
  await e1.getByLabel('门店名称').fill('河东五金铺');
  await e1.getByLabel('办理人').fill('窗口乙');
  await page.getByLabel('县域').selectOption('brook');
  await page.getByRole('button', { name: '登记团组并比选', exact: true }).click();
  await page.locator('[data-group-ready="true"]').waitFor();
  await phase('group', 'created');
  assert.equal(new URL(page.url()).searchParams.get('id'), '1');
  assert.equal(await page.locator('[data-member]').count(), 2);

  const before = await apiJson(page, origin, 'group?id=1');
  const m2Before = before.data.group.members.find(member => member.id === 'm2');
  assert.equal(m2Before.batch.totalOffset, 191520);

  // 成员金额变化 → 未受理份额重新比选（等待更新事务提交与页面重算，避免读到旧批次）
  await page.locator('[data-edit-toggle="m2"]').click();
  await page.locator('[data-edit-form="m2"]').waitFor();
  await page.locator('[data-edit-amount="m2"]').fill('100000');
  const updated = page.waitForResponse(response =>
    response.url().includes('/api/group-update') && response.request().method() === 'POST' && response.status() === 201);
  await page.locator('[data-edit-save="m2"]').click();
  await updated;
  await page.waitForFunction(() => {
    const line = document.querySelector('[data-member="m2"] [data-member-total="m2"]');
    return Boolean(line && line.textContent.includes('¥1,806.00'));
  });
  const afterEdit = await apiJson(page, origin, 'group?id=1');
  const m2After = afterEdit.data.group.members.find(member => member.id === 'm2');
  const app100k = { ...APP, county: 'brook', amount: 10000000 };
  assert.equal(m2After.batch.totalOffset, quote({ revision: 0, quotes: [] }, app100k).total.offset);
  assert.notEqual(m2After.batch.totalOffset, 191520);
  assert.equal(afterEdit.data.group.drift.length, 0);
  await phase('group', 'amount-changed');

  // 退出尚未受理的 m1：没有任何凭据/占用，次序移除后 m2 成为下一顺位
  await page.locator('[data-exit-button="m1"]').click();
  await page.locator('[data-member="m1"][data-status="exited"]').waitFor();
  assert.equal(await page.locator('[data-priority]').getAttribute('data-priority'), 'm2');
  const afterExit = await apiJson(page, origin, 'group?id=1');
  assert.deepEqual(afterExit.data.group.order, ['m2']);
  assert.equal(afterExit.data.group.counts.exited, 1);
  const pools = await apiJson(page, origin, 'pools');
  assert.equal(pools.data.reserved, 0);
  assert.equal(pools.data.confirmed, 0);
  assert.equal(pools.data.ceiling, pools.data.available);
  await page.locator('[data-accept="m2"]').waitFor();
  await phase('group', 'member-exited');
  return { editedTotal: m2After.batch.totalOffset, order: afterExit.data.group.order, pools: pools.data };
}
