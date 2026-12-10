import { county, product, policy, uses } from '../terms/catalog.js';
import { application, cashflow, totals } from '../terms/cashflow.js';
import { Fault, int, label, must } from '../terms/checks.js';
import { applySubsidy, budget, digest, quote } from './subsidy.js';
import { placeHold, resolveHold } from './decisions.js';

export const GROUP_LIMIT = 8;
export const MEMBER_ID = /^m[1-9]\d{0,3}$/;

export function fiscalYears(flow) {
  const grouped = new Map();
  for (const line of flow.months) {
    const year = line.month.slice(0, 4);
    if (!grouped.has(year)) {
      grouped.set(year, { year, periods: 0, principal: 0, interest: 0, service: 0, offset: 0, net: 0 });
    }
    const row = grouped.get(year);
    row.periods++;
    row.principal += line.principal;
    row.interest += line.interest;
    row.service += line.servicing;
    row.offset += line.offset ?? 0;
    row.net += line.net;
  }
  return [...grouped.values()].sort((a, b) => a.year.localeCompare(b.year));
}

function leanYear(row) {
  return { year: row.year, periods: row.periods, interest: row.interest, offset: row.offset, net: row.net };
}

function leanMonth(line) {
  return { month: line.month, at: line.at, interest: line.interest, principal: line.principal,
    servicing: line.servicing, gross: line.gross, offset: line.offset, net: line.net, reason: line.reason };
}

export function getGroup(state, id) {
  int(id, 1, 999999, '团组编号');
  const group = state.groups?.[id - 1];
  must(group && group.id === id, 'group', '不存在这个待办团组', 404);
  return group;
}

function memberOf(group, memberId) {
  must(typeof memberId === 'string' && MEMBER_ID.test(memberId), 'member', '成员编号格式无效', 400);
  const member = group.members.find(row => row.id === memberId);
  must(member, 'member', '团组里没有这家门店安排', 404);
  return member;
}

function crossYear(app) {
  return new Set(cashflow(app).months.map(line => line.month.slice(0, 4))).size >= 2;
}

function parseMember(raw, countyId, index) {
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'member', '成员应为对象', 400);
  const app = application(raw.application);
  must(app.county === countyId, 'county', '同组安排必须属于同一个县域年度池', 400);
  must(crossYear(app), 'cross-year', '团组比选只受理跨两个年度以上的安排', 400);
  return {
    id: 'm' + (index + 1),
    merchant: label(raw.merchant, 42, '门店名称'),
    operator: label(raw.operator || '窗口经办', 28, '办理人'),
    application: app,
  };
}

/**
 * 按窗口登记的组内优先次序，把当前真实账册的年度池依次分给本组尚未受理的成员。
 * 已关联凭据的成员其占用已经在 budget() 内，这里只投影冻结结果，不重复扣减。
 * 团组比选本身不写账、不占额度；只有 group-accept 生成预留凭据时才占用。
 */
export function planGroup(state, group) {
  const pools = budget(state, group.county);
  const funds = Object.fromEntries(Object.entries(pools).map(([year, row]) => [year, { ...row }]));
  const rows = {};
  for (const memberId of group.order) {
    const member = group.members.find(row => row.id === memberId);
    if (!member || member.exited) continue;
    if (member.quoteId) {
      const quoteRow = state.quotes[member.quoteId - 1];
      must(quoteRow && quoteRow.id === member.quoteId, 'storage', '团组成员凭据失去关联', 500);
      rows[memberId] = { id: memberId, kind: 'credential', quoteId: quoteRow.id, status: quoteRow.status,
        certificate: quoteRow.certificate, totalOffset: quoteRow.total.offset,
        years: fiscalYears(quoteRow.flow), months: quoteRow.flow.months };
      continue;
    }
    const flow = cashflow(member.application);
    flow.months = applySubsidy(flow, funds);
    const total = totals(flow);
    for (const line of flow.months) {
      const slot = funds[line.month.slice(0, 4)];
      if (slot) slot.available -= line.offset;
    }
    rows[memberId] = { id: memberId, kind: 'plan', totalOffset: total.offset,
      years: fiscalYears(flow), months: flow.months,
      stamp: digest({ application: member.application, months: flow.months, total }) };
  }
  return { rows, funds: Object.fromEntries(Object.entries(funds).map(([year, row]) =>
    [year, { ceiling: row.ceiling, available: row.available }])) };
}

function buildComparison(state, group, at) {
  const plan = planGroup(state, group);
  const previous = group.comparison?.rows ?? {};
  const rows = {};
  for (const member of group.members) {
    if (member.exited) continue; // 退出成员的批次不再留在方案中
    if (member.quoteId) {
      // 已正式受理的成员保留其被受理时看到的批次；快照缺失时用已签发凭据的冻结年度兜底。
      if (previous[member.id]) {
        rows[member.id] = previous[member.id];
      } else {
        const quoteRow = state.quotes[member.quoteId - 1];
        must(quoteRow && quoteRow.id === member.quoteId, 'storage', '团组成员凭据失去关联', 500);
        rows[member.id] = { stamp: quoteRow.stamp, totalOffset: quoteRow.total.offset,
          years: fiscalYears(quoteRow.flow).map(leanYear), months: quoteRow.flow.months.map(leanMonth) };
      }
      continue;
    }
    const row = plan.rows[member.id];
    if (!row) continue;
    rows[member.id] = { stamp: row.stamp, totalOffset: row.totalOffset,
      years: row.years.map(leanYear), months: row.months.map(leanMonth) };
  }
  return { at, revision: state.revision + 1, rows };
}

export function yearChanges(snapshotYears, liveYears) {
  const snap = Object.fromEntries(snapshotYears.map(row => [row.year, row.offset]));
  const now = Object.fromEntries(liveYears.map(row => [row.year, row.offset]));
  return [...new Set([...Object.keys(snap), ...Object.keys(now)])].sort()
    .filter(year => (snap[year] ?? 0) !== (now[year] ?? 0))
    .map(year => ({ year, shown: snap[year] ?? 0, now: now[year] ?? 0, delta: (now[year] ?? 0) - (snap[year] ?? 0) }));
}

/** 对比上一批次结果与当前真实池下的次序测算，找出所有须重新同意的在办安排。 */
export function driftList(group, plan) {
  const drift = [];
  for (const member of group.members) {
    if (member.exited || member.quoteId) continue;
    const batch = group.comparison?.rows?.[member.id];
    const live = plan.rows[member.id];
    if (!batch || !live) continue;
    const changes = yearChanges(batch.years, live.years);
    if (changes.length) {
      drift.push({ id: member.id, merchant: member.merchant, changes,
        shownTotal: batch.totalOffset, nowTotal: live.totalOffset });
    }
  }
  return drift;
}

function event(group, revision, at, type, detail = {}) {
  group.events.push({ revision, at, type, ...detail });
}

function activeOrder(group) {
  return group.members.filter(member => !member.exited).map(member => member.id);
}

export function createGroup(state, raw, at) {
  must(raw && typeof raw === 'object' && !Array.isArray(raw), 'body', '提交应为对象', 400);
  const region = county(raw.county);
  must(region, 'county', '请选择已登记县域', 400);
  must(Array.isArray(raw.members) && raw.members.length >= 2 && raw.members.length <= GROUP_LIMIT,
    'group', '团组至少包含两笔跨年安排，最多八笔', 400);
  const members = raw.members.map((item, index) => parseMember(item, region.id, index));
  let order = members.map(member => member.id);
  if (raw.order !== undefined && raw.order !== null) {
    must(Array.isArray(raw.order) && raw.order.length === members.length &&
      new Set(raw.order).size === members.length && raw.order.every(id => members.some(member => member.id === id)),
      'order', '组内优先次序须是全部成员的一种排列', 400);
    order = [...raw.order];
  }
  const group = {
    id: state.groups.length + 1,
    county: region.id,
    title: label(raw.title || '同日贴息团组', 60, '团组名称'),
    operator: label(raw.operator || '窗口', 28, '窗口经办人'),
    createdAt: at,
    order,
    members,
    comparison: null,
    events: [],
  };
  group.comparison = buildComparison(state, group, at);
  event(group, state.revision + 1, at, 'create', { count: members.length, order });
  state.groups.push(group);
  return group;
}

export function setGroupOrder(state, raw, at) {
  const group = getGroup(state, raw.id);
  const active = activeOrder(group);
  must(Array.isArray(raw.order) && raw.order.length === active.length &&
    new Set(raw.order).size === active.length && raw.order.every(id => active.includes(id)),
    'order', '优先次序须包含本组全部尚未退出的安排', 400);
  group.order = [...raw.order];
  group.comparison = buildComparison(state, group, at);
  event(group, state.revision + 1, at, 'order', { order: group.order });
  return group;
}

export function updateGroupMember(state, raw, at) {
  const group = getGroup(state, raw.id);
  const member = memberOf(group, raw.member);
  must(!member.exited, 'status', '已退出的成员不能修改', 409);
  must(!member.quoteId, 'locked', '该安排已正式受理并生成凭据，金额或条款不能在团组中改写', 409);
  const app = application(raw.application);
  must(app.county === group.county, 'county', '同组安排必须属于同一个县域年度池', 400);
  must(crossYear(app), 'cross-year', '团组安排须为跨年方案', 400);
  member.application = app;
  if (raw.merchant !== undefined) member.merchant = label(raw.merchant, 42, '门店名称');
  if (raw.operator !== undefined) member.operator = label(raw.operator, 28, '办理人');
  group.comparison = buildComparison(state, group, at);
  event(group, state.revision + 1, at, 'update', { member: member.id });
  return group;
}

export function exitGroupMember(state, raw, at) {
  const group = getGroup(state, raw.id);
  const member = memberOf(group, raw.member);
  must(!member.exited, 'status', '该门店已退出团组', 409);
  const operator = raw.operator ? label(raw.operator, 28, '办理人') : group.operator;
  let released = null;
  if (member.quoteId) {
    const quoteRow = state.quotes[member.quoteId - 1];
    must(quoteRow && quoteRow.id === member.quoteId, 'storage', '团组成员凭据失去关联', 500);
    if (quoteRow.status === 'confirmed') {
      throw new Fault('confirmed-locked', '该店额度已确认并开出凭据，退出不能释放；请按原凭据查验', 409,
        { quoteId: quoteRow.id, certificate: quoteRow.certificate });
    }
    if (quoteRow.status === 'reserved') {
      const cancelled = resolveHold(state, { id: quoteRow.id, certificate: quoteRow.certificate,
        status: 'cancelled', operator, note: label(raw.note || '团组退出，释放该店尚未确认的份额', 140, '说明') }, at);
      released = { quoteId: cancelled.id, amount: cancelled.total.offset };
    }
  }
  member.exited = true;
  member.exitedAt = at;
  group.order = group.order.filter(id => id !== member.id);
  group.comparison = buildComparison(state, group, at);
  event(group, state.revision + 1, at, 'exit', { member: member.id, released });
  return { group, released };
}

export function recompareGroup(state, raw, at) {
  const group = getGroup(state, raw.id);
  const plan = planGroup(state, group);
  const before = driftList(group, plan);
  group.comparison = buildComparison(state, group, at);
  event(group, state.revision + 1, at, 'recompare', { changed: before });
  return { group, changed: before };
}

export function acceptGroupMember(state, raw, at) {
  const group = getGroup(state, raw.id);
  const member = memberOf(group, raw.member);
  must(!member.exited, 'status', '该门店已退出团组', 409);
  must(!member.quoteId, 'status', '该安排已经正式受理', 409);
  const pending = group.order
    .map(id => group.members.find(row => row.id === id))
    .filter(row => row && !row.exited && !row.quoteId);
  const next = pending[0];
  must(next && next.id === member.id, 'order',
    '组内优先次序尚未轮到这家店，请先办理 ' + (next ? next.id : '其他安排'), 409,
    { next: next?.id ?? null });
  const plan = planGroup(state, group);
  const drift = driftList(group, plan);
  const targetDrift = drift.find(row => row.id === member.id);
  if (targetDrift) {
    throw new Fault('reconsent',
      '普通申请已占用其中一个财年额度，下列安排须重新同意后才能正式受理', 409,
      { groupId: group.id, target: member.id, members: drift });
  }
  const computed = quote(state, member.application);
  const held = placeHold(state, { application: member.application, stamp: computed.stamp,
    merchant: member.merchant, operator: member.operator }, at);
  member.quoteId = held.id;
  event(group, state.revision + 1, at, 'accept',
    { member: member.id, quoteId: held.id, drift: drift.filter(row => row.id !== member.id) });
  return { groupId: group.id, memberId: member.id, quote: held, drift: drift.filter(row => row.id !== member.id) };
}

function memberTitles(app) {
  return { productTitle: product(app.product)?.title ?? app.product,
    policyTitle: policy(app.policy)?.title ?? app.policy,
    useTitle: uses[app.use] ?? app.use };
}

function accountFor(state, group, member, planRow) {
  if (member.quoteId) {
    const quoteRow = state.quotes[member.quoteId - 1];
    must(quoteRow && quoteRow.id === member.quoteId, 'storage', '团组成员凭据失去关联', 500);
    const released = quoteRow.status === 'cancelled';
    const years = fiscalYears(quoteRow.flow).map(row => ({
      year: row.year, deductible: released ? 0 : row.offset,
      confirmed: quoteRow.status === 'confirmed' ? row.offset : 0,
      unconfirmed: quoteRow.status === 'reserved' ? row.offset : 0,
    }));
    return { status: quoteRow.status, quoteId: quoteRow.id, certificate: quoteRow.certificate,
      outcome: quoteRow.outcome ? { at: quoteRow.outcome.at, operator: quoteRow.outcome.operator,
        note: quoteRow.outcome.note, status: quoteRow.outcome.status } : null,
      total: quoteRow.status === 'cancelled' ? 0 : quoteRow.total.offset, years };
  }
  if (member.exited) {
    const years = Object.keys(county(group.county).annual).sort().map(year =>
      ({ year, deductible: 0, confirmed: 0, unconfirmed: 0 }));
    return { status: 'exited', quoteId: null, certificate: null, outcome: null, total: 0, years };
  }
  const years = (planRow?.years ?? []).map(row =>
    ({ year: row.year, deductible: row.offset, confirmed: 0, unconfirmed: row.offset }));
  return { status: 'pending', quoteId: null, certificate: null, outcome: null,
    total: planRow?.totalOffset ?? 0, years };
}

function batchFor(group, member) {
  const row = group.comparison?.rows?.[member.id];
  if (!row) return null;
  return { at: group.comparison.at, revision: group.comparison.revision, stamp: row.stamp,
    totalOffset: row.totalOffset, years: row.years.map(leanYear) };
}

export function groupSummary(state, group, plan) {
  const members = group.members.map(member => {
    const account = accountFor(state, group, member, plan?.rows[member.id]);
    const batch = batchFor(group, member);
    const changes = batch && account.status === 'pending'
      ? yearChanges(batch.years, account.years.map(row => ({ year: row.year, offset: row.deductible })))
      : [];
    return { id: member.id, merchant: member.merchant, operator: member.operator,
      application: member.application, titles: memberTitles(member.application),
      exited: Boolean(member.exited), exitedAt: member.exitedAt ?? null,
      account, batch, changes };
  });
  const drift = driftList(group, plan);
  const pendingIds = group.order.filter(id => {
    const m = group.members.find(row => row.id === id);
    return m && !m.exited && !m.quoteId;
  });
  const linked = group.members.filter(member => member.quoteId).map(member =>
    state.quotes[member.quoteId - 1]?.status);
  const active = group.members.filter(member => !member.exited);
  const quoteStates = active.map(member => member.quoteId ? state.quotes[member.quoteId - 1]?.status : null);
  const status = active.length === 0 ? 'closed' :
    quoteStates.every(state2 => state2 === 'confirmed') ? 'done' :
    quoteStates.some(state2 => state2 === 'reserved' || state2 === 'confirmed') ? 'processing' : 'todo';
  return {
    id: group.id, county: group.county, countyTitle: county(group.county).title,
    title: group.title, operator: group.operator, createdAt: group.createdAt,
    comparisonAt: group.comparison?.at ?? null, comparisonRevision: group.comparison?.revision ?? null,
    order: [...group.order], status,
    counts: { total: group.members.length,
      pending: group.members.filter(m => !m.exited && !m.quoteId).length,
      held: linked.filter(s => s === 'reserved').length,
      confirmed: linked.filter(s => s === 'confirmed').length,
      exited: group.members.filter(m => m.exited).length },
    nextId: pendingIds[0] ?? null,
    drift, members,
  };
}

export function listGroups(state) {
  return (state.groups ?? []).map(group => {
    const plan = planGroup(state, group);
    const view = groupSummary(state, group, plan);
    return { id: view.id, county: view.county, countyTitle: view.countyTitle, title: view.title,
      createdAt: view.createdAt, status: view.status, counts: view.counts,
      nextId: view.nextId, reconsent: view.drift.length, drift: view.drift };
  }).toReversed();
}

export function groupDetail(state, id) {
  const group = getGroup(state, id);
  const plan = planGroup(state, group);
  return { revision: state.revision, group: groupSummary(state, group, plan) };
}

export function groupMonths(state, id, memberId) {
  const group = getGroup(state, id);
  const member = memberOf(group, memberId);
  if (member.quoteId) {
    const quoteRow = state.quotes[member.quoteId - 1];
    must(quoteRow && quoteRow.id === member.quoteId, 'storage', '团组成员凭据失去关联', 500);
    return { source: 'credential', member: member.id, merchant: member.merchant,
      quoteId: quoteRow.id, certificate: quoteRow.certificate, status: quoteRow.status,
      at: quoteRow.at, months: quoteRow.flow.months };
  }
  const batch = group.comparison?.rows?.[member.id];
  if (batch?.months?.length) {
    return { source: 'batch', member: member.id, merchant: member.merchant,
      at: group.comparison.at, revision: group.comparison.revision, months: batch.months };
  }
  const plan = planGroup(state, group);
  const row = plan.rows[member.id];
  must(row?.months?.length, 'member', '该成员暂无可展开的期次', 404);
  return { source: 'plan', member: member.id, merchant: member.merchant, months: row.months };
}

/** 启动/写入时的结构校验：团组修订标记与报价修订共同构成完整次序。 */
export function verifyGroups(state) {
  for (const [index, group] of (state.groups ?? []).entries()) {
    must(group.id === index + 1, 'storage', '团组编号失去连续性', 500);
    must(county(group.county), 'storage', '团组县域无效', 500);
    must(Array.isArray(group.members) && group.members.length >= 2 &&
      new Set(group.members.map(member => member.id)).size === group.members.length,
      'storage', '团组成员结构损坏', 500);
    const ids = new Set(group.members.map(member => member.id));
    must(Array.isArray(group.order) && new Set(group.order).size === group.order.length &&
      group.order.every(id => ids.has(id)), 'storage', '团组优先次序损坏', 500);
    for (const member of group.members) {
      application(member.application);
      if (member.quoteId) {
        const row = state.quotes[member.quoteId - 1];
        must(row && row.id === member.quoteId && row.flow.app.county === group.county,
          'storage', '团组凭据关联损坏', 500);
      }
    }
    must(Array.isArray(group.events), 'storage', '团组事件缺失', 500);
    for (const ev of group.events) must(Number.isSafeInteger(ev.revision), 'storage', '团组事件次序损坏', 500);
    if (group.comparison) {
      must(Number.isSafeInteger(group.comparison.revision) && group.comparison.rows,
        'storage', '团组比选快照损坏', 500);
    }
  }
}

export function groupRevisionMarkers(state) {
  const markers = [];
  for (const group of state.groups ?? []) {
    for (const ev of group.events) markers.push(ev.revision);
    if (group.comparison) markers.push(group.comparison.revision);
  }
  return markers;
}
