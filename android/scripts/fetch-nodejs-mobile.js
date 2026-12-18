#!/usr/bin/env node
// android/scripts/fetch-nodejs-mobile.js: downloads the nodejs-mobile Android build (libnode.so per ABI +
// the Node headers) into android/app/libnode/ (gitignored). Run once before the first Gradle build, and
// again after changing NODEJS_MOBILE_VERSION. The zip is pinned by SHA-256 (taken from the release asset
// when this version was adopted; nodejs-mobile publishes no checksums).
// Only arm64-v8a is kept (the app ships for arm64 only; see android/PLAN.md).
// Usage: node android/scripts/fetch-nodejs-mobile.js [--force]
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { downloadFile } = require('../../scripts/lib/download');

const NODEJS_MOBILE_VERSION = '18.20.4';
const ZIP_SHA256 = 'bd7321eaa1a7602fbe0bb87302df2d79d87835cf4363fbdd17c350dbb485c2af';
const ABIS = ['arm64-v8a'];
const URL = `https://github.com/nodejs-mobile/nodejs-mobile/releases/download/v${NODEJS_MOBILE_VERSION}/nodejs-mobile-v${NODEJS_MOBILE_VERSION}-android.zip`;

const outDir = path.resolve(__dirname, '..', 'app', 'libnode');
const stampFile = path.join(outDir, 'VERSION');

async function main() {
  const force = process.argv.includes('--force');
  if (!force && fs.existsSync(stampFile) && fs.readFileSync(stampFile, 'utf8').trim() === NODEJS_MOBILE_VERSION) {
    console.log(`nodejs-mobile ${NODEJS_MOBILE_VERSION} already in ${outDir}`);
    return;
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nodejs-mobile-'));
  try {
    const zip = path.join(tmp, 'nodejs-mobile.zip');
    console.log(`Downloading ${URL}`);
    await downloadFile(URL, zip, { timeoutMs: 600000 });
    const hash = crypto.createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
    if (hash !== ZIP_SHA256) throw new Error(`SHA-256 mismatch: expected ${ZIP_SHA256}, got ${hash}`);
    const unpacked = path.join(tmp, 'unpacked');
    const res = spawnSync('unzip', ['-q', zip, '-d', unpacked], { stdio: 'inherit' });
    if (res.status !== 0) throw new Error('unzip failed');

    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, 'bin'), { recursive: true });
    fs.cpSync(path.join(unpacked, 'include'), path.join(outDir, 'include'), { recursive: true });
    for (const abi of ABIS) {
      fs.cpSync(path.join(unpacked, 'bin', abi), path.join(outDir, 'bin', abi), { recursive: true });
    }
    fs.writeFileSync(stampFile, `${NODEJS_MOBILE_VERSION}\n`);
    console.log(`nodejs-mobile ${NODEJS_MOBILE_VERSION} ready in ${outDir}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`fetch-nodejs-mobile: ${err.message}`);
  process.exit(1);
});
