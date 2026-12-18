// The REVELation Android app. Before the first build: node android/scripts/fetch-nodejs-mobile.js
// Each build runs android/scripts/prepare-node-project.js (task prepareNodeProject) to bundle the
// server from ../revelation. Version name comes from the wrapper's package.json.
import groovy.json.JsonSlurper

plugins {
    id("com.android.application")
}

val repoRoot = rootProject.projectDir.parentFile
@Suppress("UNCHECKED_CAST")
val wrapperVersion = (JsonSlurper().parse(File(repoRoot, "package.json")) as Map<String, Any>)["version"] as String
// 1.2.3 -> 10203
val wrapperVersionCode = wrapperVersion.split(".").map { it.filter(Char::isDigit).toIntOrNull() ?: 0 }
    .let { (it + listOf(0, 0, 0)).take(3) }.let { (a, b, c) -> a * 10000 + b * 100 + c }

android {
    namespace = "com.revelation.snapshot"
    compileSdk = 36
    ndkVersion = "27.3.13750724"

    defaultConfig {
        applicationId = "com.revelation.snapshot"
        minSdk = 26
        targetSdk = 36
        versionCode = wrapperVersionCode
        versionName = wrapperVersion
        ndk { abiFilters += "arm64-v8a" }
        externalNativeBuild {
            cmake { arguments += listOf("-DANDROID_STL=c++_shared", "-DANDROID_SUPPORT_FLEXIBLE_PAGE_SIZES=ON") }
        }
    }

    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.31.6"
        }
    }

    sourceSets {
        getByName("main") {
            jniLibs.directories.add("libnode/bin")
        }
    }

    androidResources {
        // Already compressed; storing it lets the app stream it straight out of the APK.
        noCompress += "zip"
    }

    buildFeatures { buildConfig = true }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

val prepareNodeProject by tasks.registering(Exec::class) {
    description = "Bundles revelation/server and android/node into assets/nodejs-project.zip"
    workingDir = repoRoot
    commandLine("node", "android/scripts/prepare-node-project.js")
    inputs.dir(File(repoRoot, "android/node"))
    inputs.dir(File(repoRoot, "revelation/server"))
    inputs.dir(File(repoRoot, "revelation/js"))
    inputs.dir(File(repoRoot, "revelation/dist"))
    inputs.file(File(repoRoot, "android/scripts/prepare-node-project.js"))
    outputs.file(File(projectDir, "src/main/assets/nodejs-project.zip"))
    outputs.file(File(projectDir, "src/main/assets/nodejs-project.zip.sha256"))
}
tasks.named("preBuild") { dependsOn(prepareNodeProject) }

dependencies {
    // Origin-restricted document-start scripts and message listeners (presenter mode).
    implementation("androidx.webkit:webkit:1.18.0")
    // "Scan QR code…": Google's scanner UI from Play services (no camera permission in this app).
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
}
