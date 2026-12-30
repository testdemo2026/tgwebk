plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "org.tweb.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "org.tweb.android"
        minSdk = 24
        targetSdk = 36
        versionCode = 4
        versionName = "0.2.30"

        // Includes native yt-dlp + Python + FFmpeg + QuickJS binaries from youtubedl-android.
        vectorDrawables.useSupportLibrary = true
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86", "x86_64")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            // Uses debug signing only when no release keystore is configured locally.
            // Supply RELEASE_STORE_FILE/PASSWORD/KEY_ALIAS/KEY_PASSWORD via env or gradle.properties for Play upload.
            val storeFile = System.getenv("RELEASE_STORE_FILE") ?: project.findProperty("RELEASE_STORE_FILE") as String?
            if(!storeFile.isNullOrBlank()) {
                signingConfigs.create("release") {
                    this.storeFile = file(storeFile)
                    storePassword = System.getenv("RELEASE_STORE_PASSWORD") ?: project.findProperty("RELEASE_STORE_PASSWORD") as String?
                    keyAlias = System.getenv("RELEASE_KEY_ALIAS") ?: project.findProperty("RELEASE_KEY_ALIAS") as String?
                    keyPassword = System.getenv("RELEASE_KEY_PASSWORD") ?: project.findProperty("RELEASE_KEY_PASSWORD") as String?
                }
                signingConfig = signingConfigs.getByName("release")
            } else {
                signingConfig = signingConfigs.getByName("debug")
            }
        }
        debug {
            isDebuggable = true
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = true
    }

    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
        resources {
            excludes += setOf(
                "/META-INF/{AL2.0,LGPL2.1}",
                "/META-INF/DEPENDENCIES",
                "/META-INF/INDEX.LIST"
            )
        }
    }

    // Keep web assets uncompressed so WebViewAssetLoader can stream WASM/media efficiently.
    androidResources {
        noCompress += listOf("wasm", "tgs", "mp3", "ogg", "mp4", "webp", "bin")
    }

    bundle {
        abi { enableSplit = true }
        density { enableSplit = true }
        language { enableSplit = false }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    // Pure JVM HTTP client supporting HTTP/HTTPS/SOCKS5 proxies and streaming uploads/downloads
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // Bundled yt-dlp + Python + FFmpeg + QuickJS runtime (zero host dependency)
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
    implementation("io.github.junkfood02.youtubedl-android:ffmpeg:0.18.1")
}
