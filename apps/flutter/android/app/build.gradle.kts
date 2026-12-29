import java.util.Properties

plugins {
    id("com.android.application")
    id("com.google.gms.google-services")
    id("com.google.firebase.crashlytics")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

// Upload key for store builds, from key.properties or from Codemagic, which
// passes it in the environment. See "Release builds" in README.md.
val keystoreProperties = Properties().apply {
    val file = rootProject.file("key.properties")
    val codemagicKeystore = System.getenv("CM_KEYSTORE_PATH")
    if (file.exists()) {
        file.inputStream().use { load(it) }
    } else if (!codemagicKeystore.isNullOrEmpty()) {
        setProperty("storeFile", codemagicKeystore)
        setProperty("storePassword", System.getenv("CM_KEYSTORE_PASSWORD") ?: "")
        setProperty("keyAlias", System.getenv("CM_KEY_ALIAS") ?: "")
        setProperty("keyPassword", System.getenv("CM_KEY_PASSWORD") ?: "")
    }
}

android {
    namespace = "com.delta.mobile"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        applicationId = "app.crosswirex.delta"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    signingConfigs {
        if (keystoreProperties.isNotEmpty()) {
            create("release") {
                storeFile = rootProject.file(keystoreProperties.getProperty("storeFile"))
                storePassword = keystoreProperties.getProperty("storePassword")
                keyAlias = keystoreProperties.getProperty("keyAlias")
                keyPassword = keystoreProperties.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            // Without an upload key the build is debug-signed: fine for testing
            // on a device, but the stores reject it.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}
