'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('../scripts/render-instances');

const alpha = { id: 'alpha', entryPort: 28444, codexPort: 8768, dshPort: 8769 };
const beta = { id: 'beta', entryPort: 28445, codexPort: 8770, dshPort: 8771 };
const manifest = { serverIp: '203.0.113.10', sshPort: 22, instances: [alpha, beta] };

test('reject duplicate IDs, cross-role port conflicts and unsafe names', () => {
  for (const other of [
    { ...beta, id: 'alpha' },
    { ...beta, entryPort: alpha.codexPort },
    { ...beta, codexPort: 8767 },
    { ...beta, id: '../beta' },
    { ...beta, phoneUser: 'tunnel-alpha' },
  ]) assert.throws(() => render({ ...manifest, instances: [alpha, other] }));
});

test('separate SSH claims, nginx credentials and Cookie files', () => {
  const bundle = render(manifest);
  const [nginx] = bundle['nginx.conf'];
  const [sshd] = bundle['sshd.conf'];
  const [guard] = bundle['dsh-instance-network'];
  const [cookie] = bundle['dsh-instance-cookie'];
  for (const { id, entryPort, codexPort, dshPort } of manifest.instances) {
    const site = nginx.split('server {').find(block => block.includes(`listen 127.0.0.1:${entryPort};`));
    assert.ok(site.includes(`auth_basic "DSH Remote ${entryPort}"`));
    assert.ok(site.includes(`auth_basic_user_file /etc/dsh-instances/${id}/web.htpasswd;`));
    assert.ok(site.includes(`include /etc/dsh-instances/${id}/*.cookie;`));
    assert.ok(site.includes(`proxy_pass http://127.0.0.1:${codexPort}/;`));
    assert.ok(site.includes(`proxy_pass http://127.0.0.1:${dshPort};`));
    const match = sshd.split(`Match User dsh_${id}\n`)[1].split('Match all')[0];
    assert.ok(match.includes(`PermitListen 127.0.0.1:${codexPort} 127.0.0.1:${dshPort}\n`));
    assert.ok(match.includes('AllowStreamLocalForwarding no'));
    for (const port of [codexPort, dshPort]) {
      assert.ok(guard.includes(`-d 127.0.0.0/8 --dport ${port} -m owner ! --uid-owner www-data -j REJECT`));
    }
    assert.ok(cookie.includes(`dsh_${id}) dir=/etc/dsh-instances/${id}`));
  }
});

test('phone and tunnel proxy identities have different destinations and default deny', () => {
  const bundle = render(manifest);
  const acl = JSON.parse(bundle['hysteria-acl.json'][0]);
  assert.equal(acl.length, 5);
  assert.deepEqual(acl.at(-1), { outbound: 'reject' });
  for (const [offset, instance] of manifest.instances.entries()) {
    const phone = acl[offset * 2];
    const tunnel = acl[offset * 2 + 1];
    assert.equal(phone.match, `auth.id == "phone-${instance.id}" && proto == "tcp" && dst.host == "203.0.113.10" && dst.port == ${instance.entryPort}`);
    assert.equal(tunnel.match, `auth.id == "tunnel-${instance.id}" && proto == "tcp" && dst.host == "203.0.113.10" && dst.port == 22`);
  }
  const shared = render({ ...manifest, instances: [alpha, { ...beta, phoneUser: 'phone-alpha' }] });
  assert.match(JSON.parse(shared['hysteria-acl.json'][0])[2].match, /auth.id == "phone-alpha"/);
});
