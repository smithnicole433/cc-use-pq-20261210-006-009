import { cells, h, head, link, money, reasons, table } from './widgets.js';

const STATUS = { pending: '待受理', reserved: '已预留', confirmed: '已确认', cancelled: '已释放', exited: '已退出' };
const SCOPE = '组内优先次序只决定本组尚未受理安排的办理先后，不是全县统一排队规则；普通申请与其他团组按各自凭据独立占用年度池。';

const chip = (text, warn, attrs) => h('span', { class: 'chip' + (warn ? ' chip-warn' : ''), ...(attrs ?? {}) }, text);

function yearTable(m) {
  const batch = Object.fromEntries((m.batch?.years ?? []).map(r => [r.year, r.offset]));
  const changed = Object.fromEntries(m.changes.map(r => [r.year, r]));
  return table(['年度', '批次可抵', '当前可抵', '已确认', '尚未确认'], m.account.years.map(r =>
    cells({ 'data-account-year': r.year, class: changed[r.year] ? 'drift-row' : null },
      [r.year + ' 年', money(batch[r.year] ?? 0), money(r.deductible), money(r.confirmed), money(r.unconfirmed)])));
}

function driftBoxes(m) {
  if (!m.changes.length) return null;
  return h('div', { class: 'drift-box', 'data-member-drift': m.id },
    h('p', { class: 'drift-title' }, m.merchant + ' 的年度额度与上一批次不一致，须重新同意：'),
    ...m.changes.map(c => h('p', { 'data-drift-year': c.year },
      c.year + ' 财年：批次 ' + money(c.shown) + ' → 当前 ' + money(c.now) + '（差额 ' + money(c.delta) + '）')));
}

function exitButton(gid, m, ctx) {
  const btn = h('button', { type: 'button', class: 'btn-danger', 'data-exit-button': m.id }, '退出该店未确认份额');
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      const r = await ctx.submit('group-exit', { id: gid, member: m.id });
      ctx.report(r.result.released
        ? '已退出 ' + m.merchant + '，释放尚未确认的 ' + money(r.result.released.amount)
        : m.merchant + ' 无已占用份额，已移出待办比选');
      ctx.refresh();
    } catch (error) {
      ctx.report(error.message, true);
      btn.disabled = false;
    }
  });
  return h('div', { class: 'line' }, btn);
}

function memberCard(g, m, ctx, dock) {
  const rank = g.order.indexOf(m.id);
  const pending = m.account.status === 'pending' && !m.exited;
  const isNext = g.nextId === m.id;
  const sums = m.account.years.reduce((a, r) => ({ c: a.c + r.confirmed, u: a.u + r.unconfirmed }), { c: 0, u: 0 });
  const expand = h('button', { type: 'button', class: 'btn-ghost', 'data-expand': m.id, 'aria-expanded': 'false' }, '展开期次');
  expand.addEventListener('click', async () => {
    if (dock.dataset.member === m.id) {
      dock.dataset.member = '';
      dock.replaceChildren(h('h2', {}, '期次明细'), h('p', { class: 'muted' }, '点击“展开期次”逐期核对。'));
      expand.setAttribute('aria-expanded', 'false');
      return;
    }
    dock.dataset.member = m.id;
    dock.setAttribute('data-member-months', m.id);
    dock.replaceChildren(h('h2', {}, m.merchant + ' · 期次'), h('p', {}, '正在读取期次…'));
    try {
      const data = await ctx.read('group-months', { id: g.id, member: m.id });
      if (!ctx.live() || !dock.isConnected) return;
      dock.replaceChildren(h('h2', {}, m.merchant + ' · ' + data.months.length + ' 期'),
        h('p', { class: 'muted', 'data-months-source': data.source },
          data.source === 'credential' ? '来自已签发凭据 #' + data.quoteId + ' 的冻结逐期数据' :
          data.source === 'batch' ? '来自最近一次团组比选批次（' + data.at + '）' : '按当前额度实时测算'),
        table(['月份', '归本', '利息', '服务费', '贴息', '净还款', '原因'],
          data.months.map(line => cells({ 'data-month': line.month },
            [line.month, money(line.principal), money(line.interest), money(line.servicing),
              money(line.offset), money(line.net), reasons[line.reason] ?? line.reason]))));
      expand.setAttribute('aria-expanded', 'true');
      performance.mark('group-months:' + m.id);
    } catch (error) { dock.replaceChildren(h('h2', {}, '期次明细'), h('p', { class: 'warning' }, error.message)); }
  });

  const actions = [h('div', { class: 'line' }, expand)];
  if (pending) {
    const editSlot = h('div', { 'data-edit-slot': m.id });
    const editToggle = h('button', { type: 'button', class: 'btn-ghost', 'data-edit-toggle': m.id }, '修改金额');
    editToggle.addEventListener('click', async () => {
      if (editSlot.children.length) { editSlot.replaceChildren(); return; }
      editToggle.disabled = true;
      try {
        const { editAmountForm } = await import('./group-edit.js');
        editSlot.append(editAmountForm(m, ctx));
      } catch (error) { ctx.report(error.message, true); }
      finally { editToggle.disabled = false; }
    });
    actions.push(h('div', { class: 'line' }, editToggle), editSlot);
    if (isNext) {
      const accept = h('button', { type: 'button', 'data-accept': m.id }, '正式受理该安排');
      accept.addEventListener('click', async () => {
        accept.disabled = true;
        try {
          const r = await ctx.submit('group-accept', { id: g.id, member: m.id, operator: m.operator });
          ctx.report('已正式受理 ' + m.merchant + '，生成预留凭据 #' + r.result.quote.id);
          performance.mark('group-accept:' + m.id);
          ctx.refresh();
        } catch (error) {
          accept.disabled = false;
          ctx.report(error.message, true);
          if (error.code === 'reconsent') ctx.refresh();
        }
      });
      actions.push(h('div', { class: 'line' }, accept));
    } else {
      actions.push(h('p', { class: 'muted', 'data-wait-order': g.nextId }, '组内下一顺位为 ' + g.nextId + '，本安排等待按序办理。'));
    }
    actions.push(exitButton(g.id, m, ctx));
  } else if (m.account.status === 'reserved') {
    actions.push(link('前往凭据页办理确认 #' + m.account.quoteId, { view: 'history', id: m.account.quoteId }),
      h('a', { download: true, href: '/api/csv?id=' + m.account.quoteId }, '下载冻结逐月 CSV'));
    actions.push(exitButton(g.id, m, ctx));
  } else if (m.account.status === 'confirmed') {
    actions.push(link('打开原凭据 #' + m.account.quoteId, { view: 'history', id: m.account.quoteId }),
      h('a', { download: true, href: '/api/csv?id=' + m.account.quoteId }, '下载逐月 CSV'));
    if (m.account.outcome) actions.push(h('p', { class: 'muted', 'data-outcome': '' },
      m.account.outcome.operator + ' · ' + m.account.outcome.note));
  } else {
    actions.push(h('p', { class: 'muted' }, m.exited ? '该店已退出团组' : '该安排不在当前批次中'));
    if (m.account.quoteId) actions.push(link('查验释放凭据 #' + m.account.quoteId, { view: 'history', id: m.account.quoteId }));
  }

  return h('section', { class: 'card member-card', 'data-member': m.id,
    'data-status': m.exited ? 'exited' : m.account.status },
    h('div', { class: 'member-head' },
      rank >= 0 ? h('span', { class: 'rank-badge', 'data-rank': String(rank + 1) }, '优先 ' + (rank + 1)) : null,
      h('h3', { 'data-member-name': m.merchant }, m.merchant),
      chip(m.exited ? '已退出' : (STATUS[m.account.status] ?? m.account.status), m.changes.length > 0,
        { 'data-member-state': m.exited ? 'exited' : m.account.status })),
    h('p', { class: 'muted', 'data-member-terms': m.id },
      m.titles.productTitle + ' · ' + m.titles.policyTitle + ' · ' + m.titles.useTitle +
      ' · ' + m.application.first + ' 起 ' + m.application.term + ' 期 · 本金 ' + money(m.application.amount)),
    h('p', { class: 'member-total', 'data-member-total': m.id },
      '批次合计 ' + money(m.batch?.totalOffset ?? 0) + ' · 当前可抵 ' + money(m.account.total) +
      ' · 已确认 ' + money(sums.c) + ' · 尚未确认 ' + money(sums.u)),
    yearTable(m), driftBoxes(m),
    m.account.certificate ? h('p', { class: 'hash', 'data-certificate': m.account.certificate }, m.account.certificate) : null,
    ...actions);
}

function priorityCard(g, ctx) {
  const byId = Object.fromEntries(ctx.members.map(m => [m.id, m]));
  const move = async (i, d) => {
    const order = [...g.order], j = i + d;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    try {
      await ctx.submit('group-order', { id: g.id, order });
      ctx.report('组内优先次序已登记，批次已按新次序重算');
      ctx.refresh();
    } catch (error) { ctx.report(error.message, true); }
  };
  return h('section', { class: 'card', 'data-priority': g.order.join(',') },
    h('h2', {}, '窗口登记的组内优先次序'),
    h('p', { class: 'muted' }, '次序只决定本组尚未受理安排逐笔办理的先后；登记后立即按当前年度池重新比选。'),
    h('ol', { class: 'order-list' }, g.order.map((id, i) => h('li', { class: 'order-row', 'data-order-id': id },
      h('span', { class: 'rank-badge' }, String(i + 1)),
      h('span', { class: 'order-name' }, byId[id]?.merchant ?? id),
      h('span', { class: 'order-actions' },
        h('button', { type: 'button', class: 'btn-ghost', 'aria-label': (byId[id]?.merchant ?? id) + '前移',
          disabled: i === 0, onclick: () => move(i, -1) }, '前移'),
        h('button', { type: 'button', class: 'btn-ghost', 'aria-label': (byId[id]?.merchant ?? id) + '后移',
          disabled: i === g.order.length - 1, onclick: () => move(i, 1) }, '后移'))))),
    h('p', { class: 'scope-note', 'data-scope': '' }, SCOPE));
}

function recompareBanner(g, ctx) {
  if (!g.drift.length) return null;
  const btn = h('button', { type: 'submit', 'data-recompare-button': '' }, '重新比选，更新批次结果');
  return h('form', { class: 'drift-box', 'data-reconsent': g.drift.map(r => r.id).join(','), onsubmit: async e => {
    e.preventDefault(); btn.disabled = true;
    try {
      await ctx.submit('group-recompare', { id: g.id });
      ctx.report('已按当前账册重新比选，相关安排可按新批次办理');
      ctx.refresh();
    } catch (error) { ctx.report(error.message, true); btn.disabled = false; }
  } },
    h('h2', {}, '正式受理前发现额度变动：以下安排须重新同意'),
    ...g.drift.map(r => h('div', { 'data-reconsent-member': r.id },
      h('strong', {}, r.merchant + '（' + r.id + '）'),
      ...r.changes.map(c => h('p', { 'data-reconsent-year': c.year }, c.year + ' 财年 ' + money(c.shown) + ' → ' + money(c.now))))),
    h('p', { class: 'muted' }, '其他财年已确认的承诺和已签发凭据不受影响，仍按原凭据查验。'),
    btn);
}

export async function render(params) {
  const { query, read, submit, report, refresh, live } = params;
  const id = Number(query.get('id'));
  const data = await read('group', { id });
  const g = data.group;
  const ctx = { read, submit, report, refresh, live, members: g.members, groupId: g.id };
  const dock = h('section', { class: 'card months-dock', 'data-months-dock': '' },
    h('h2', {}, '期次明细'),
    h('p', { class: 'muted' }, '展开任一家店的期次，核对逐月本金、利息、服务费与贴息。'));
  const inOrder = new Set(g.order);
  const ordered = [...g.order.map(mid => g.members.find(m => m.id === mid)).filter(Boolean),
    ...g.members.filter(m => !inOrder.has(m.id))];
  const statusName = { todo: '待办团组', processing: '办理中', done: '已办结', closed: '已关闭' }[g.status];
  return [
    head('团组 #' + g.id + ' · ' + g.countyTitle,
      g.title + ' · 窗口 ' + g.operator + ' · 创建 ' + g.createdAt + ' · 账册修订 ' + data.revision),
    h('section', { class: 'card group-summary', 'data-group-id': g.id, 'data-group-status': g.status, 'data-group-ready': 'true' },
      h('div', { class: 'line' }, chip(statusName, g.drift.length > 0, { 'data-group-state': g.status }),
        h('span', { class: 'muted', 'data-counts': '' },
          '待受理 ' + g.counts.pending + ' · 已预留 ' + g.counts.held + ' · 已确认 ' + g.counts.confirmed + ' · 已退出 ' + g.counts.exited))),
    recompareBanner(g, ctx),
    priorityCard(g, ctx),
    h('section', { class: 'stack', 'data-members': g.members.length }, ordered.map(m => memberCard(g, m, ctx, dock))),
    dock,
    h('nav', { class: 'line' }, link('返回团组列表', { view: 'groups' }),
      link('打开额度账册', { view: 'treasury', county: g.county, year: '2027' })),
  ];
}
