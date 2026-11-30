// Top-level build file where you can add configuration options common to all sub-projects/modules.
buildscript {
    dependencies {
        constraints {
            // AGP 9.5.3 (sdk-common, builder, bundletool, jetifier) still pulls versions with open
            // GHSA advisories onto the build classpath. Floor them; drop each once AGP ships it.
            classpath(libs.buildcp.bcprov)
            classpath(libs.buildcp.bcpkix)
            classpath(libs.buildcp.bcutil)
            classpath(libs.buildcp.jose4j)
            classpath(libs.buildcp.jdom2)
            classpath(libs.buildcp.commons.lang3)
            classpath(libs.buildcp.guava)
        }
    }
}

plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.google.services) apply false
    alias(libs.plugins.kotlin.android) apply false
}
