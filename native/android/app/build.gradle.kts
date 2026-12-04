import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    // AGP 9: Kotlin desteği yerleşik; org.jetbrains.kotlin.android uygulanmaz.
    id("com.android.application")
}

android {
    namespace = "dev.kionel.enroll"
    compileSdk = 36

    defaultConfig {
        applicationId = "dev.kionel.enroll"
        minSdk = 28
        targetSdk = 36
        versionCode = 1
        versionName = "0.1.0"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    lint {
        // AGP 9.5 + Gradle 9.9: incelenmiş çift; sürüm uyarıları Dependabot grubuyla izlenir.
        disable += setOf("AndroidGradlePluginVersion", "ObsoleteSdkInt")
    }
}

kotlin {
    compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
}
