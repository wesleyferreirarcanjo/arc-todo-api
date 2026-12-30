const assert = require('node:assert/strict');
const { validate, pilot } = require('./review-pilot');

pilot().then(report => {
  validate(report);
  for (const delta of [{ browser: [] }, { humanVerdict: 'approved' }, { restored: false }, { checks: [] },
    { browser: report.browser.map(r => ({ ...r, screen: undefined })) },
    { browser: report.browser.slice(1) }, { release: 'approved' }]) {
    assert.throws(() => validate({ ...report, ...delta }));
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
}).catch(error => { console.error(error); process.exitCode = 1; });
