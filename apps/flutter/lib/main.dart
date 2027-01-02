import 'package:flutter/foundation.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:google_fonts/google_fonts.dart';

import 'core/push.dart';
import 'core/telemetry.dart';
import 'core/theme/app_colors.dart';
import 'core/theme/app_theme.dart';
import 'core/theme/appearance.dart';
import 'features/auth/auth_provider.dart';
import 'features/auth/opening_layer.dart';
import 'features/live_match/call_layer.dart';
import 'features/live_match/call_plans.dart';
import 'features/live_match/incoming_call.dart';
import 'features/live_match/ongoing_call.dart';
import 'features/live_match/power_hour_alert.dart';
import 'features/settings/known_people.dart';
import 'features/settings/usage_prompt.dart';
import 'features/wallet/store.dart';
import 'navigation/app_router.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Every font the app uses is bundled in assets/fonts.
  GoogleFonts.config.allowRuntimeFetching = false;
  LicenseRegistry.addLicense(() async* {
    for (final font in ['DMSans', 'PlusJakartaSans']) {
      final text = await rootBundle.loadString('assets/fonts/OFL-$font.txt');
      yield LicenseEntryWithLineBreaks([font], text);
    }
    yield LicenseEntryWithLineBreaks(
      ['Camera check'],
      await rootBundle.loadString('assets/licenses/camera_check.txt'),
    );
  });
  final (appearance, usage) = await (loadAppearance(), loadUsageChoice()).wait;
  final telemetry = Telemetry();
  await telemetry.start(usage);
  runApp(
    ProviderScope(
      overrides: [
        initialAppearanceProvider.overrideWithValue(appearance),
        initialUsageChoiceProvider.overrideWithValue(usage),
        telemetryProvider.overrideWithValue(telemetry),
      ],
      child: const DeltaApp(),
    ),
  );
}

class DeltaApp extends ConsumerStatefulWidget {
  const DeltaApp({super.key});

  @override
  ConsumerState<DeltaApp> createState() => _DeltaAppState();
}

class _DeltaAppState extends ConsumerState<DeltaApp> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    AppColors.palette = _wanted();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangePlatformBrightness() => _applyPalette();

  AppPalette _wanted() {
    final appearance = ref.read(appearanceProvider);
    final system = WidgetsBinding.instance.platformDispatcher.platformBrightness;
    return AppPalette.pick(brightness: appearance.brightness(system), look: appearance.look);
  }

  void _applyPalette() {
    final palette = _wanted();
    if (identical(palette, AppColors.palette)) return;
    AppColors.palette = palette;
    // Widgets read AppColors directly rather than through the context, so
    // nothing tells them it changed. Redraw them all; they keep their state.
    void redraw(Element element) {
      element.markNeedsBuild();
      element.visitChildren(redraw);
    }

    redraw(context as Element);
  }

  Future<void> _afterSignIn() async {
    ref.read(knownPeopleProvider.notifier).keepUp();
    final router = ref.read(appRouterProvider);
    await ref.read(pushProvider).start((path) {
      // Or it would open behind the call.
      ref.read(ongoingCallProvider.notifier).shrink();
      router.go(path);
    });
    if (!mounted || !ref.read(telemetryProvider).available) return;
    if (ref.read(usageChoiceProvider).analytics != null) return;
    // Not over a call or a chat. Asked at the next start instead.
    if (router.state.uri.path != '/discover') return;
    final context = router.routerDelegate.navigatorKey.currentContext;
    if (context != null && context.mounted) await askForUsageData(context, ref);
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(appearanceProvider, (_, _) => _applyPalette());
    ref.listen(authProvider.select((auth) => auth.status), (_, status) {
      if (status == AuthStatus.authenticated) _afterSignIn();
    });
    // Keeps it running: purchases can come in on any screen.
    ref.listen(storeProvider, (_, _) {});
    return MaterialApp.router(
      title: 'Delta',
      debugShowCheckedModeBanner: false,
      theme: buildDeltaTheme(),
      themeAnimationDuration: Duration.zero,
      routerConfig: ref.watch(appRouterProvider),
      // Calls go above the opening animation. Everything else waits under it.
      builder: (_, child) => IncomingCallLayer(
        child: OpeningLayer(child: CallLayer(child: PowerHourAlertLayer(child: CallPlanAlertLayer(child: child!)))),
      ),
    );
  }
}
