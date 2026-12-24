const assert = require('node:assert/strict');
const { joinFleet } = require('../dist/cloud/fleet');
const { CloudService } = require('../dist/cloud/cloud.service');

const cloud = new CloudService();
cloud.call = (_actor, _source, _method, path) => path;
assert.equal(cloud.listApps('admin', 'mcp', 'main'), '/v1/apps?serverId=main');
assert.equal(cloud.listApps('admin', 'ui'), '/v1/apps');

const key = 'arc:app';
const servers = [1, 2].map(id => ({
  id, metricsServerId: 'm' + id, observerServerId: 'o' + id,
  apps: [{id:'app', name:'same', workload:key, latestStatus:'healthy'}],
}));
const metrics = [
  {serverId:'m1', workload:key, restarts:2},
  {serverId:'m2', workload:key, restarts:15},
  {serverId:'m1', workload:'swarm:same', restarts:50},
];
const observer = [{serverId:'o1', workload:key, errors:0}];
const [one, two] = joinFleet(servers, metrics, observer);
assert.equal(one.apps[0].metrics.restarts, 2);
assert.equal(two.apps[0].metrics.restarts, 15);
assert.equal(one.apps[0].observer.errors, 0);
assert.equal(two.apps[0].observer, null);
assert.equal(joinFleet(servers, null, observer)[0].apps[0].metrics, null);

const { FleetService } = require('../dist/cloud/fleet');
async function requestCount(size) {
  const inventory = Array.from({length: size}, (_, i) => ({...servers[0], id: i}));
  let count = 0;
  const source = {
    async listServers() { count++; return []; },
    async fleet() { count++; return metrics; },
  };
  const service = new FleetService({async inventory() { count++; return inventory; }}, source,
    {...source, async fleet() { count++; throw Error('offline'); }});
  const result = await service.read('admin', 'ui', '24h');
  assert.equal(result.servers.length, size);
  assert.equal(result.observerAvailable, false);
  assert.equal(result.servers[0].apps[0].metrics.restarts, 2);
  return count;
}
Promise.all([requestCount(1), requestCount(50)]).then(counts => assert.deepEqual(counts, [5, 5]));
