// 一次性/可重放地在额度账册中登记验收用的“两家各 24 期、竞争两个年度池”待办团组。
// 用法：node bench/seed-group.js（COUNTY_DB 可切换持久化文件，默认 var/county.sqlite3）。
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openJournal } from '../journal/store.js';

const app = { county: 'field', product: 'evenly', policy: 'reopen', use: 'upgrade',
  first: '2027-01', term: 24, amount: 12000000 };
const data = {
  county: 'field', title: '同日两家二十四期团组', operator: '窗口登记员',
  members: [
    { merchant: '溪岸杂货铺', operator: '何工', application: app },
    { merchant: '桥南百货', operator: '梁工', application: { ...app } },
  ],
};

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const filename = process.env.COUNTY_DB ?? 'var/county.sqlite3';
  const journal = openJournal(filename);
  try {
    const receipt = journal.perform('group-create', 'seed-group-two-24-pools', data);
    const id = receipt.result.id;
    const port = process.env.PORT ?? 4196;
    console.log(JSON.stringify({
      db: filename, groupId: id, replayed: receipt.replayed, revision: receipt.revision,
      url: `http://127.0.0.1:${port}/?view=group&id=${id}`,
      listUrl: `http://127.0.0.1:${port}/?view=groups`,
    }, null, 2));
  } finally {
    journal.close();
  }
}
