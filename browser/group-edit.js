import { h, label } from './widgets.js';

export function editAmountForm(member, ctx) {
  const yuan = h('input', { type: 'number', min: 10000, max: 120000, required: true,
    value: String(member.application.amount / 100), 'data-edit-amount': member.id });
  const btn = h('button', { type: 'submit', 'data-edit-save': member.id }, '保存金额并重新比选');
  return h('form', { class: 'inline-form', 'data-edit-form': member.id, onsubmit: async event => {
    event.preventDefault();
    btn.disabled = true;
    try {
      await ctx.submit('group-update', { id: ctx.groupId, member: member.id,
        application: { ...member.application, amount: Number(yuan.value) * 100 } });
      ctx.report('成员金额已变化，尚未正式受理的份额已重新比选');
      ctx.refresh();
    } catch (error) {
      ctx.report(error.message, true);
      btn.disabled = false;
    }
  } }, label('借款金额（元）', yuan), btn);
}
