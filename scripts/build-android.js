// Build the Android APK: node scripts/build-android.js [release|debug]   (npm run build:android[:debug])
// Does the steps in android/PLAN.md "Building": fetch nodejs-mobile if missing, build revelation/ (dist/vendor,
// dist/css), then run Gradle under JDK 21 (the Android Gradle Plugin does not support newer JDKs).
// Gradle itself runs android/scripts/prepare-node-project.js. Release builds are signed from the keystore named in
// ~/.gradle/gradle.properties and the password in the keyring (see android/app/build.gradle.kts); they stop if missing.
// Needs the Android SDK (android/local.properties sdk.dir, or ANDROID_HOME). Does not install the APK.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const rootDir = path.resolve(__dirname, '..');
const androidDir = path.join(rootDir, 'android');
const type = (process.argv[2] || 'release').toLowerCase();
if (type !== 'release' && type !== 'debug') {
  console.error('Usage: node scripts/build-android.js [release|debug]');
  process.exit(1);
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) {
    console.error(`\n❌ ${[cmd, ...args].join(' ')} failed${r.error ? `: ${r.error.message}` : ''}`);
    process.exit(r.status || 1);
  }
}

// JDK 21: honour JAVA_HOME only if it is 21, else look in the usual places.
const jdkCandidates = [process.env.JAVA_HOME, '/usr/lib/jvm/java-21-openjdk-amd64', '/usr/lib/jvm/java-21-openjdk'];
const javaHome = jdkCandidates.find((p) => p && /(^|[-/])21([-./]|$)/.test(p) && fs.existsSync(path.join(p, 'bin', 'java')));
if (!javaHome) {
  console.error('❌ JDK 21 not found (set JAVA_HOME to it; e.g. sudo apt install openjdk-21-jdk-headless).');
  process.exit(1);
}

const localProps = path.join(androidDir, 'local.properties');
if (!fs.existsSync(localProps)) {
  const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Android', 'Sdk');
  if (!fs.existsSync(sdk)) {
    console.error('❌ Android SDK not found: install it under ~/Android/Sdk or set ANDROID_HOME (android/PLAN.md).');
    process.exit(1);
  }
  fs.writeFileSync(localProps, `sdk.dir=${sdk}\n`);
  console.log(`Wrote android/local.properties (sdk.dir=${sdk})`);
}

if (!fs.existsSync(path.join(androidDir, 'app', 'libnode', 'bin'))) {
  console.log('▶ Fetching nodejs-mobile...');
  run('node', [path.join(androidDir, 'scripts', 'fetch-nodejs-mobile.js')]);
}

console.log('▶ Building revelation (dist/vendor, dist/css)...');
run('npm', ['run', 'build'], { cwd: path.join(rootDir, 'revelation') });

const task = type === 'release' ? 'assembleRelease' : 'assembleDebug';
console.log(`▶ Gradle ${task} (JDK ${javaHome})...`);
run(path.join(androidDir, 'gradlew'), [task], { cwd: androidDir, env: { ...process.env, JAVA_HOME: javaHome } });

const outDir = path.join(androidDir, 'app', 'build', 'outputs', 'apk', type);
const apks = fs.existsSync(outDir) ? fs.readdirSync(outDir).filter((f) => f.endsWith('.apk')) : [];
console.log(apks.length ? `\n✅ ${apks.map((f) => path.join(outDir, f)).join('\n   ')}` : `\n⚠️ Gradle finished but no APK found in ${outDir}`);
