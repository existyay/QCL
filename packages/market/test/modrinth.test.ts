import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MarketClient, parseProject, parseSearch, parseVersion, type FetchLike } from '@qcl/market';

interface RecordedCall {
  url: string;
  init?: RequestInit;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
}

function clientWith(payload: unknown, calls: RecordedCall[], status = 200): MarketClient {
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, ...(init ? { init } : {}) });
    return jsonResponse(payload, status);
  };
  return new MarketClient({ baseUrl: 'https://example.test/v2', fetchImpl, cacheTtlMs: 60_000 });
}

const searchPayload = {
  hits: [
    {
      project_id: 'P1',
      slug: 'entity-culling',
      title: 'Entity Culling',
      description: 'Async path tracing to hide occluded entities',
      project_type: 'mod',
      categories: ['fabric', 'forge', 'optimization'],
      downloads: 12_345_678,
      follows: 4321,
      icon_url: 'https://cdn.example/icon.png',
      latest_version: 'v2',
    },
  ],
  offset: 0,
  limit: 20,
  total_hits: 1,
};

const versionPayload = [
  {
    id: 'v1',
    project_id: 'P1',
    name: 'Entity Culling 1.7.3',
    version_number: '1.7.3',
    game_versions: ['1.20.1'],
    loaders: ['forge', 'fabric'],
    date_published: '2024-01-01T00:00:00Z',
    downloads: 100,
    files: [
      { url: 'https://cdn.example/entity.jar', filename: 'entityculling.jar', primary: true, size: 123, hashes: { sha1: 'aa', sha512: 'bb' } },
      { url: 'https://cdn.example/sources.jar', filename: 'sources.jar', primary: false, size: 10, hashes: { sha1: 'cc' } },
    ],
    dependencies: [
      { version_id: 'depv1', project_id: 'DEP1', dependency_type: 'required' },
      { version_id: null, project_id: 'OPT1', dependency_type: 'optional' },
    ],
  },
];

test('MarketClient.search：facets/排序/分页正确，响应解析为 camelCase', async () => {
  const calls: RecordedCall[] = [];
  const client = clientWith(searchPayload, calls);
  const result = await client.search({ query: 'entity', type: 'mod', gameVersion: '1.20.1', loader: 'forge', limit: 20, offset: 40, sort: 'downloads' });
  assert.equal(calls.length, 1);
  const url = new URL(calls[0]!.url);
  assert.equal(url.pathname, '/v2/search');
  assert.equal(url.searchParams.get('query'), 'entity');
  assert.equal(url.searchParams.get('index'), 'downloads');
  assert.equal(url.searchParams.get('offset'), '40');
  const facets = JSON.parse(url.searchParams.get('facets') ?? '[]') as string[][];
  assert.deepEqual(facets, [['project_type:mod'], ['versions:1.20.1'], ['categories:forge']]);
  assert.equal(new Headers(calls[0]!.init?.headers).get('user-agent'), 'QCL/1.0 (Quick MC Launcher)');

  assert.equal(result.totalHits, 1);
  assert.equal(result.hits[0]?.title, 'Entity Culling');
  assert.equal(result.hits[0]?.downloads, 12_345_678);
  assert.equal(result.hits[0]?.iconUrl, 'https://cdn.example/icon.png');
});

test('MarketClient.search：资源包/光影不追加 loader facet；相同请求命中缓存', async () => {
  const calls: RecordedCall[] = [];
  const client = clientWith(searchPayload, calls);
  await client.search({ type: 'resourcepack', gameVersion: '1.21' });
  await client.search({ type: 'resourcepack', gameVersion: '1.21' });
  assert.equal(calls.length, 1, '相同 URL 应命中缓存');
  const facets = JSON.parse(new URL(calls[0]!.url).searchParams.get('facets') ?? '[]') as string[][];
  assert.deepEqual(facets, [['project_type:resourcepack'], ['versions:1.21']]);

  await client.search({ type: 'shader', gameVersion: '1.21', loader: 'fabric' });
  const shaderFacets = JSON.parse(new URL(calls[1]!.url).searchParams.get('facets') ?? '[]') as string[][];
  assert.deepEqual(shaderFacets, [['project_type:shader'], ['versions:1.21']]);
});

test('MarketClient.versions：game_versions / loaders 以 JSON 数组传递，完整解析文件与依赖', async () => {
  const calls: RecordedCall[] = [];
  const client = clientWith(versionPayload, calls);
  const versions = await client.versions('P1', { gameVersion: '1.20.1', loader: 'forge' });
  const url = new URL(calls[0]!.url);
  assert.equal(url.pathname, '/v2/project/P1/version');
  assert.deepEqual(JSON.parse(url.searchParams.get('game_versions') ?? '[]'), ['1.20.1']);
  assert.deepEqual(JSON.parse(url.searchParams.get('loaders') ?? '[]'), ['forge']);
  assert.equal(versions.length, 1);
  const version = versions[0]!;
  assert.equal(version.versionNumber, '1.7.3');
  assert.equal(version.files[0]?.primary, true);
  assert.equal(version.files[0]?.sha1, 'aa');
  assert.equal(version.dependencies[0]?.dependencyType, 'required');
  assert.equal(version.dependencies[1]?.dependencyType, 'optional');
});

test('MarketClient.project / projects / version：解析与批量 POST', async () => {
  const calls: RecordedCall[] = [];
  const projectPayload = {
    id: 'P1',
    slug: 'entity-culling',
    title: 'Entity Culling',
    description: 'desc',
    project_type: 'mod',
    categories: ['optimization'],
    downloads: 10,
    followers: 2,
    icon_url: 'https://cdn.example/icon.png',
    source_url: 'https://github.com/example',
    game_versions: ['1.20.1'],
    loaders: ['forge'],
  };
  const project = await clientWith(projectPayload, calls).project('entity-culling');
  assert.equal(project.title, 'Entity Culling');
  assert.equal(project.gameVersions[0], '1.20.1');
  assert.equal(project.loaders[0], 'forge');

  const calls2: RecordedCall[] = [];
  const client2 = clientWith([projectPayload], calls2);
  const projects = await client2.projects(['P1', 'P1', 'P2']);
  assert.equal(projects.length, 1);
  assert.equal(calls2[0]!.init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(calls2[0]!.init?.body)), { ids: ['P1', 'P2'] });

  const calls3: RecordedCall[] = [];
  const version = await clientWith(versionPayload[0], calls3).version('v1');
  assert.equal(version.id, 'v1');
});

test('解析器容错：缺字段回退默认值，非法响应不崩溃', () => {
  const search = parseSearch({ hits: [{ title: 'x' }], total_hits: 'bad' });
  assert.equal(search.hits[0]?.projectId, '');
  assert.equal(search.hits[0]?.downloads, 0);
  assert.equal(search.totalHits, 0);
  const project = parseProject(undefined);
  assert.equal(project.title, '未命名项目');
  assert.equal(project.projectType, 'mod');
  const version = parseVersion({ files: 'bad', dependencies: null });
  assert.equal(version.files.length, 0);
  assert.equal(version.dependencies.length, 0);
});

test('HTTP 错误包含状态码与响应摘要', async () => {
  const client = clientWith({ error: 'rate limited' }, [], 429);
  await assert.rejects(() => client.search({ query: 'x' }), /HTTP 429/);
});
