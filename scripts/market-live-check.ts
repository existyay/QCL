/**
 * 真实 Modrinth 安装冒烟脚本（需要网络）：
 *   npx tsx scripts/market-live-check.ts [instanceId] [query]
 * 默认使用 .qcl-demo 数据与 1.20.1-forge 实例。
 */
import path from 'node:path';
import { QclService } from '@qcl/service';

const instanceId = process.argv[2] ?? '1.20.1-forge';
const query = process.argv[3] ?? 'Entity Culling';
const service = new QclService({
  dataDir: path.resolve('.qcl-demo/data'),
  gameDir: path.resolve('.qcl-demo/game'),
});

const result = await service.searchMarket({ query, type: 'mod', instanceId, limit: 5 });
console.log(`search "${query}": ${result.totalHits} hits`);
for (const hit of result.hits) console.log(`- ${hit.title} (${hit.projectId}) ${hit.downloads} downloads`);
const first = result.hits[0];
if (!first) throw new Error('no search hits');

const versions = await service.marketVersions(first.projectId, instanceId);
console.log(`versions compatible with ${instanceId}: ${versions.length}`);
if (!versions[0]) throw new Error('no compatible version');

const install = await service.installResource({ projectId: first.projectId, instanceId, versionId: versions[0].id });
console.log(`installed ${install.installed.length} files into ${install.destination}`);
for (const item of install.installed) console.log(`- ${item.dependency ? '[dep]' : '[main]'} ${item.filename} (${item.title})`);
for (const warning of install.warnings) console.log(`! ${warning}`);
