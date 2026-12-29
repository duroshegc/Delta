import 'package:dio/dio.dart';
import 'package:firebase_analytics/firebase_analytics.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'config/env.dart';
import 'firebase.dart';

/// What someone lets us collect about how the app runs.
class UsageChoice {
  const UsageChoice({this.analytics, this.crashes = true});

  /// Null until they were asked. Nothing is collected before a yes.
  final bool? analytics;
  final bool crashes;

  UsageChoice copyWith({bool? analytics, bool? crashes}) => UsageChoice(
        analytics: analytics ?? this.analytics,
        crashes: crashes ?? this.crashes,
      );

  String encode() => '${analytics ?? ''},$crashes';

  static UsageChoice decode(String? saved) {
    final [analytics, ...rest] = (saved ?? '').split(',');
    return UsageChoice(
      analytics: bool.tryParse(analytics),
      crashes: !rest.contains('false'),
    );
  }
}

const _storage = FlutterSecureStorage();
const _key = 'delta.usage';

/// Read before the app starts. If that fails, nothing is collected this time.
Future<UsageChoice> loadUsageChoice() async {
  try {
    return UsageChoice.decode(await _storage.read(key: _key).timeout(const Duration(seconds: 2)));
  } catch (_) {
    return const UsageChoice(analytics: false, crashes: false);
  }
}

final initialUsageChoiceProvider = Provider<UsageChoice>((ref) => const UsageChoice());

final usageChoiceProvider =
    NotifierProvider<UsageChoiceNotifier, UsageChoice>(UsageChoiceNotifier.new);

class UsageChoiceNotifier extends Notifier<UsageChoice> {
  @override
  UsageChoice build() => ref.watch(initialUsageChoiceProvider);

  void setAnalytics(bool allowed) => _change(state.copyWith(analytics: allowed));

  void setCrashes(bool allowed) => _change(state.copyWith(crashes: allowed));

  void _change(UsageChoice next) {
    state = next;
    _storage.write(key: _key, value: next.encode()).ignore();
    ref.read(telemetryProvider).apply(next).ignore();
  }
}

final telemetryProvider = Provider<Telemetry>((ref) => Telemetry());

/// Google Analytics and Crashlytics. Does nothing in builds without the Firebase
/// settings. This is a dating app: never send ids of people, names, texts,
/// interests or places, and keep the privacy policy in step with what is sent.
class Telemetry {
  bool _started = false;
  bool _analytics = false;
  String? _screen;

  bool get available => _started;

  Future<void> start(UsageChoice choice) async {
    if (!Env.hasFirebase) return;
    try {
      await startFirebase();
      _started = true;
      final show = FlutterError.onError;
      FlutterError.onError = (details) {
        show?.call(details);
        _record(details.exception, details.stack);
      };
      PlatformDispatcher.instance.onError = (error, stack) {
        _record(error, stack);
        return false;
      };
      await apply(choice);
    } catch (error) {
      debugPrint('Analytics and crash reports are off: $error');
    }
  }

  Future<void> apply(UsageChoice choice) async {
    if (!_started) return;
    final analytics = FirebaseAnalytics.instance;
    final allowed = choice.analytics ?? false;
    _analytics = allowed;
    if (allowed) {
      await analytics.setConsent(
        analyticsStorageConsentGranted: true,
        adStorageConsentGranted: false,
        adUserDataConsentGranted: false,
        adPersonalizationSignalsConsentGranted: false,
      );
    }
    await analytics.setAnalyticsCollectionEnabled(allowed);
    // Also forgets the random id that tied the earlier events together.
    if (choice.analytics == false) await analytics.resetAnalyticsData();

    final crashes = FirebaseCrashlytics.instance;
    await crashes.setCrashlyticsCollectionEnabled(choice.crashes && !kDebugMode);
    if (!choice.crashes) await crashes.deleteUnsentReports();
  }

  /// [pattern] is the route as written in the router, such as `/matches/chat/:matchId`.
  void screen(String pattern) {
    if (!_analytics || pattern.isEmpty || pattern == _screen) return;
    _screen = pattern;
    FirebaseAnalytics.instance.logScreenView(screenName: pattern).ignore();
  }

  void event(String name, [Map<String, Object>? details]) {
    if (!_analytics) return;
    FirebaseAnalytics.instance.logEvent(name: name, parameters: details).ignore();
  }

  void _record(Object error, StackTrace? stack) {
    // A failed request is not a crash, and its address can hold someone's id.
    if (error is DioException) return;
    FirebaseCrashlytics.instance.recordError(withoutContent(error), stack, fatal: true).ignore();
  }

  /// These quote the text they could not read, which may be a message or a name.
  @visibleForTesting
  static Object withoutContent(Object error) => switch (error) {
        FormatException(:final message) => 'FormatException: $message',
        ArgumentError(:final name, :final message) => 'ArgumentError: ${name ?? ''} $message',
        _ => error,
      };
}
