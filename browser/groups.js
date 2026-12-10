import { h, head, link, table } from './widgets.js';

const STATUS = { todo: '待办', processing: '办理中', done: '已办结', closed: '已关闭' };

export async function render({ read }) {
  const data = await read('groups');
  const rows = data.rows.map(row => h('tr', { 'data-group-row': row.id },
    h('td', {}, link('#' + row.id, { view: 'group', id: row.id })),
    h('td', {}, row.countyTitle),
    h('td', {}, row.title),
    h('td', {}, h('span', { class: 'chip' + (row.reconsent ? ' chip-warn' : '') }, STATUS[row.status] ?? row.status)),
    h('td', { 'data-group-counts': row.id },
      '待受理 ' + row.counts.pending + ' / 已确认 ' + row.counts.confirmed + ' / 退出 ' + row.counts.exited),
    h('td', {}, row.reconsent ? h('span', { class: 'chip chip-warn' }, row.reconsent + ' 笔须重新同意')
      : h('span', { class: 'muted' }, '批次一致')),
    h('td', {}, link('打开团组', { view: 'group', id: row.id }))));
  return [
    head('团组比选与实际办理', '多家门店同日申请时，先把两笔以上跨年安排放在同一组里比选，再按窗口登记的组内次序逐笔受理。'),
    h('section', { class: 'card scope-note' }, '组内优先次序只决定这一组尚未受理安排的先后，不能当作县里所有业务的统一排队规则；普通申请仍按自己的测算与预留独立办理。'),
    h('div', { class: 'line' }, link('登记新团组', { view: 'group-new' })),
    data.rows.length ? h('section', { class: 'card' },
      table(['团组', '县域', '名称', '状态', '成员', '额度变动', '办理'], rows)) :
      h('section', { class: 'card' }, h('p', {}, '账册里还没有待办团组。'),
        link('登记第一个团组', { view: 'group-new' })),
  ];
}
