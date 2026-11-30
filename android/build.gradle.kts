// Top-level build file where you can add configuration options common to all sub-projects/modules.
buildscript {
    dependencies {
        constraints {
            // AGP 9.5.3 (sdk-common, builder, bundletool, jetifier) still pulls versions with open
            // GHSA advisories onto the build classpath. Floor them; drop each once AGP ships it.
            // :app applies the same bundle to androidLintTool.
            libs.bundles.buildcp.floors.get().forEach { classpath(it) }
        }
    }
}

plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.google.services) apply false
    alias(libs.plugins.kotlin.android) apply false
}
