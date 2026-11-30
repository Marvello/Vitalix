import java.net.DatagramSocket
import java.net.InetAddress
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Properties

val localProps = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
fun localProp(key: String): String? =
    localProps.getProperty(key) ?: project.findProperty(key) as String? ?: System.getenv(key)

val versionProps = Properties().apply {
    val f = rootProject.file("version.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.google.services)
}

/**
 * Debug default: the machine's LAN address, not localhost. localhost only works
 * through an `adb reverse` tunnel, which drops when the device screen sleeps —
 * fatal for a long background backfill. Falls back to the tunnel if no LAN
 * address can be determined.
 */
fun defaultDebugServerUrl(): String {
    // Ask the routing table which local address would be used to reach the
    // outside world. Enumerating interfaces instead picks up virtual ones
    // (Docker, VPNs) that the phone cannot route to. No packets are sent.
    val host: String = try {
        DatagramSocket().use { socket ->
            socket.connect(InetAddress.getByName("8.8.8.8"), 53)
            socket.localAddress.hostAddress
        } ?: "localhost"
    } catch (e: Exception) {
        "localhost"
    }
    return "http://$host:3000/api/health"
}

/**
 * Build-time server URL. The `vitalixServerUrl` Gradle property (or the
 * VITALIX_SERVER_URL environment variable) wins, otherwise the per-build-type
 * default below. Quoted for buildConfigField, which takes a Java literal.
 */
fun serverUrl(default: String): String {
    val value = localProp("vitalixServerUrl")
        ?: localProp("VITALIX_SERVER_URL")
        ?: default
    return "\"$value\""
}

android {
    namespace = "com.android.vitalix"
    compileSdk {
        version = release(37)
    }

    signingConfigs {
        create("beta") {
            storeFile = localProp("VITALIX_BETA_STORE_FILE")?.let(::file) // unset in CI: file("") would fail configuration
            storePassword = localProp("VITALIX_BETA_STORE_PASSWORD") ?: ""
            keyAlias = localProp("VITALIX_BETA_KEY_ALIAS") ?: ""
            keyPassword = localProp("VITALIX_BETA_KEY_PASSWORD") ?: ""
        }
        create("production") {
            storeFile = localProp("VITALIX_PROD_STORE_FILE")?.let(::file) // unset in CI: file("") would fail configuration
            storePassword = localProp("VITALIX_PROD_STORE_PASSWORD") ?: ""
            keyAlias = localProp("VITALIX_PROD_KEY_ALIAS") ?: ""
            keyPassword = localProp("VITALIX_PROD_KEY_PASSWORD") ?: ""
        }
    }

    flavorDimensions += "environment"
    productFlavors {
        create("production") {
            dimension = "environment"
            applicationId = "com.android.vitalix"
            versionCode = (versionProps.getProperty("production.versionCode") ?: "1").toInt()
            versionName = versionProps.getProperty("production.versionName") ?: "1.0.0"
            resValue("string", "app_name", "Vitalix")
            buildConfigField("String", "ZEALOT_ENDPOINT",
                "\"${localProp("ZEALOT_ENDPOINT") ?: ""}\"")
            buildConfigField("String", "ZEALOT_CHANNEL_KEY",
                "\"${localProp("ZEALOT_PROD_CHANNEL_KEY") ?: ""}\"")
        }
        create("beta") {
            dimension = "environment"
            applicationId = "com.android.vitalix.beta"
            versionCode = (versionProps.getProperty("beta.versionCode") ?: "1").toInt()
            versionName = versionProps.getProperty("beta.versionName") ?: "1.0.0"
            resValue("string", "app_name", "Vitalix Beta")
            buildConfigField("String", "ZEALOT_ENDPOINT",
                "\"${localProp("ZEALOT_ENDPOINT") ?: ""}\"")
            buildConfigField("String", "ZEALOT_CHANNEL_KEY",
                "\"${localProp("ZEALOT_BETA_CHANNEL_KEY") ?: ""}\"")
        }
    }

    defaultConfig {
        applicationId = "com.android.vitalix"
        minSdk = 30
        targetSdk = 37

        // Stamp the build time so the Settings footer can show which build is
        // installed. Local time, minute precision — enough to tell two builds apart.
        val buildTime = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm")
            .withZone(ZoneId.systemDefault())
            .format(Instant.now())
        buildConfigField("String", "BUILD_TIME", "\"$buildTime\"")

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        debug {
            buildConfigField("String", "DEFAULT_SERVER_URL", serverUrl(defaultDebugServerUrl()))
        }
        release {
            signingConfig = signingConfigs.getByName("production")
            buildConfigField("String", "DEFAULT_SERVER_URL", serverUrl(""))
            optimization {
                enable = false
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
    buildFeatures {
        buildConfig = true
        viewBinding = true
        resValues = true
    }
}

// The `release` build type defaults to the production signing config above.
// Beta release builds must sign with the beta keystore instead — the new
// Variant API is the only way to override a build-type-level signing config
// per flavor on AGP 9 (there is no per-flavor `signingConfig` DSL property
// for application modules).
androidComponents {
    onVariants(selector().withBuildType("release").withFlavor("environment" to "beta")) { variant ->
        variant.signingConfig.setConfig(android.signingConfigs.getByName("beta"))
    }
}

dependencies {
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.androidx.core.ktx)
    implementation(libs.material)
    implementation(libs.health.connect.client)
    implementation(libs.okhttp)
    implementation(libs.json)
    implementation(libs.tink.android)
    implementation(libs.work.runtime.ktx)
    implementation(libs.coroutines.android)
    implementation(libs.kotlin.reflect)
    implementation(libs.firebase.messaging)
    testImplementation(libs.junit)
    testImplementation(libs.kotlin.test)
    testImplementation(libs.json)
    testImplementation(libs.coroutines.test)
    testImplementation(libs.mockito.core)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    constraints {
        // connect-client pulls guava 32.0.1 (GHSA deserialization advisory); drop once it ships >= 33.7.2.
        implementation(libs.guava)
        // Lint's tool classpath (lint → sdk-common) pulls the same vulnerable versions as AGP;
        // same floors as the root buildscript.
        libs.bundles.buildcp.floors.get().forEach { add("androidLintTool", it) }
    }
}