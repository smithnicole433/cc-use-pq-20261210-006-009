import { h, head, label, link, pick } from './widgets.js';

function editor(index, directory) {
  const box = h('section', { class: 'card member-editor', 'data-editor': index },
    h('h3', {}, '门店安排 ' + (index + 1)),
    h('div', { class: 'pair' },
      label('门店名称', h('input', { maxlength: 42, required: true, placeholder: '如：溪岸杂货铺' })),
      label('办理人', h('input', { maxlength: 28, required: true, value: '窗口经办' }))),
    h('div', { class: 'pair' },
      label('产品', pick('product', directory.products.map(row => [row.id, row.title]), 'evenly')),
      label('贴息口径', pick('policy', directory.policies.map(row => [row.id, row.title]), 'reopen'))),
    h('div', { class: 'pair' },
      label('资金用途', pick('use', Object.entries(directory.uses), 'upgrade')),
      label('首期月份', h('input', { type: 'month', value: '2027-01', min: '2027-01', max: '2028-12', required: true }))),
    h('div', { class: 'pair' },
      label('贷款月数', h('input', { type: 'number', value: 24, min: 3, max: 24, required: true })),
      label('借款金额（元）', h('input', { type: 'number', value: 120000, min: 10000, max: 120000, required: true }))));
  const inputs = box.querySelectorAll('input, select');
  return {
    node: box,
    collect() {
      const [merchant, operator, product, policy, use, first, term, yuan] = inputs;
      return { merchant: merchant.value, operator: operator.value,
        application: { county: countyValue, product: product.value, policy: policy.value, use: use.value,
          first: first.value, term: Number(term.value), amount: Number(yuan.value) * 100 } };
    },
  };
}

let countyValue = 'field';

export async function render({ query, read, submit, report, go }) {
  const directory = await read('directory');
  countyValue = query.get('county') && directory.counties.some(row => row.id === query.get('county'))
    ? query.get('county') : directory.counties[0].id;
  const county = pick('county', directory.counties.map(row => [row.id, row.title]), countyValue);
  county.addEventListener('change', () => { countyValue = county.value; });
  const title = h('input', { maxlength: 60, required: true, value: '同日申请跨年贴息团组' });
  const operator = h('input', { maxlength: 28, required: true, value: '窗口登记员' });
  const editors = [editor(0, directory), editor(1, directory)];
  const wrap = h('div', { class: 'stack', 'data-editors': '2' }, editors.map(item => item.node));
  const add = h('button', { type: 'button', class: 'btn-ghost', 'data-add-member': '' }, '再加一家店');
  add.addEventListener('click', () => {
    if (editors.length >= 8) return;
    const item = editor(editors.length, directory);
    editors.push(item);
    wrap.append(item.node);
    wrap.dataset.editors = String(editors.length);
  });
  const button = h('button', { type: 'submit' }, '登记团组并比选');
  const form = h('form', { class: 'stack', onsubmit: async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      const result = await submit('group-create', {
        county: county.value, title: title.value, operator: operator.value,
        members: editors.map(item => item.collect()),
      });
      report('团组 #' + result.result.id + ' 已登记，批次比选完成');
      go({ view: 'group', id: result.result.id });
    } catch (error) {
      report(error.message, true);
      button.disabled = false;
    }
  } },
    h('h2', {}, '登记团组'),
    h('p', { class: 'muted' }, '至少两笔跨年安排，须属于同一县域；登记后系统按当前年度池和默认次序给出每家店各年度可抵金额。'),
    h('div', { class: 'pair' }, label('县域', county), label('团组名称', title)),
    label('窗口经办人', operator), wrap, add, button);
  return [head('登记待办团组', '团组是这一批同日申请的比选与办理容器，优先次序在团组详情中登记。'),
    h('section', { class: 'card' }, form),
    h('p', {}, link('返回团组列表', { view: 'groups' }))];
}
