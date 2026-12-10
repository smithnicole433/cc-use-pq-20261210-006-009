import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openJournal } from '../journal/store.js';
import { server } from '../server.js';
import { build } from './build.js';
import { browser, profile } from './profile.js';
import { initial } from './timing.js';
import { race } from './competition.js';
import { narrow, office } from './flows.js';
import { groupManage, groupRace } from './group.js';

const COLD_LIMIT_BYTES = 23 * 1024;
const CLS_LIMIT = 0.05;

async function run(chrome, assets, operation, small) {
  const store = openJournal(':memory:', () => new Date('2026-12-10T10:00:00.000Z'));
  const service = server(store, assets);
  try {
    service.listen(0, '127.0.0.1');
    await once(service, 'listening');
    return await profile(chrome, 'http://127.0.0.1:' + service.address().port, operation, small);
  } finally {
    await new Promise(resolve => service.close(resolve));
    store.close();
  }
}

export async function acceptance() {
  const work = await mkdtemp(join(tmpdir(), 'county-render-'));
  let chrome;
  try {
    const splitFolder = join(work, 'split'), fullFolder = join(work, 'single');
    const manifest = { split: await build('split', splitFolder), single: await build('single', fullFolder) };
    chrome = await browser();
    const split = await run(chrome, splitFolder, office, false);
    const single = await run(chrome, fullFolder, office, false);
    const mobile = await run(chrome, splitFolder, narrow, true);
    const competition = await run(chrome, splitFolder, race, true);
    const group = await run(chrome, splitFolder, groupRace, true);
    const manage = await run(chrome, splitFolder, groupManage, true);
    assert.equal(competition.phases[0].script.files.length, 2);
    const cold = group.phases.find(row => row.name === 'cold-group');
    assert.ok(cold, '缺少团组冷启动阶段');
    const coldScript = cold.script.transfer;
    const coldBusiness = cold.business.transfer;
    const coldTransfer = coldScript + coldBusiness;
    assert.ok(coldTransfer <= COLD_LIMIT_BYTES,
      '团组冷启动脚本与接口实传 ' + coldTransfer + ' B 超过 23 KiB（脚本 ' + coldScript + '，接口 ' + coldBusiness + '）');
    assert.ok(group.cls <= CLS_LIMIT, '团组生产路径 CLS ' + group.cls + ' 超过 0.05');
    assert.ok(manage.cls <= CLS_LIMIT, '团组登记管理路径 CLS ' + manage.cls + ' 超过 0.05');
    const comparison = initial(split, single);
    assert.deepEqual(split.actual, single.actual);
    assert.ok(comparison.saved > 0);
    assert.equal(split.phases[0].script.files.length, 1);
    assert.equal(single.coverage.length, 1);
    assert.ok(split.coverage.length >= 6);
    for (const row of [split, single, mobile, competition, group, manage]) {
      assert.equal(row.overflow, false);
      assert.deepEqual(row.errors, []);
    }
    return { comparison, split, single, mobile, competition, group, manage,
      groupCold: { limit: COLD_LIMIT_BYTES, scriptTransfer: coldScript, businessTransfer: coldBusiness,
        totalTransfer: coldTransfer, scriptBytes: cold.script.bytes, businessBytes: cold.business.bytes,
        cls: group.cls }, manifest };
  } finally {
    await chrome?.close();
    await rm(work, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  console.log(JSON.stringify(await acceptance(), null, 2));
}
