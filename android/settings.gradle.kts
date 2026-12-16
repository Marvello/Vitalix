// Settings-plugin classpath (foojay resolver) pulls httpclient < 4.5.13 (GHSA-7r82-7xv7-xcpj).
// Floor it here: the root buildscript floors (libs.bundles.buildcp.floors) don't reach this classpath,
// and the version catalog isn't available in a settings buildscript. Drop once the plugin ships it.
buildscript {
    dependencies {
        constraints {
            classpath("org.apache.httpcomponents:httpclient:4.5.14")
        }
    }
}

pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}
plugins {
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "Vitalix"
include(":app")
