import 'dart:math';

import 'package:delta_flutter/core/theme/app_colors.dart';
import 'package:delta_flutter/core/theme/app_typography.dart';
import 'package:delta_flutter/core/theme/appearance.dart';
import 'package:delta_flutter/core/theme/liquid_glass.dart';
import 'package:delta_flutter/core/providers.dart';
import 'package:delta_flutter/main.dart';
import 'package:delta_flutter/shared/widgets/network_photo.dart';
import 'package:delta_flutter/shared/widgets/screen_backdrop.dart';
import 'package:material_ui/material_ui.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:google_fonts/google_fonts.dart';

import 'session_test.dart' show MemoryTokenStorage;

double _contrast(Color a, Color b) {
  final (la, lb) = (a.computeLuminance(), b.computeLuminance());
  return (max(la, lb) + 0.05) / (min(la, lb) + 0.05);
}

void main() {
  GoogleFonts.config.allowRuntimeFetching = false;
  tearDown(() => AppColors.palette = AppPalette.light);

  final palettes = {
    'light': AppPalette.light,
    'dark': AppPalette.dark,
    'glass light': AppPalette.glassLight,
    'glass dark': AppPalette.glassDark,
    'liquid light': AppPalette.liquidLight,
    'liquid dark': AppPalette.liquidDark,
  };

  for (final MapEntry(key: name, value: p) in palettes.entries) {
    test('$name text can be read everywhere', () {
      // Glass takes on whatever colour is behind it, so try them all.
      final behind = [
        p.background,
        if (p.glass) ...GlassBackdrop.pools(dark: p.brightness == Brightness.dark),
      ];
      final problems = <String>[];
      void check(String what, Color text, Color on, Color base) {
        final ratio = _contrast(text, Color.alphaBlend(on, base));
        if (ratio < 4.5) problems.add('$what ${ratio.toStringAsFixed(2)}');
      }

      for (final base in behind) {
        for (final (where, on) in [
          ('background', base),
          ('surface', p.surface),
          ('surface2', p.surface2),
          ('sheet', p.sheet),
        ]) {
          check('textPrimary on $where', p.textPrimary, on, base);
          check('textSecondary on $where', p.textSecondary, on, base);
          check('textMuted on $where', p.textMuted, on, base);
          check('primaryAccent on $where', p.primaryAccent, on, base);
          check('liveDim on $where', p.liveDim, on, base);
          check('danger on $where', p.danger, on, base);
          check('success on $where', p.success, on, base);
        }
        check('primaryDim on its tint', p.primaryDim, p.primaryGlow, base);
        check('liveDim on its tint', p.liveDim, p.liveGlow, base);
        check('deltDim on its tint', p.deltDim, p.deltGlow, base);
        check('danger on its tint', p.danger, p.dangerBg, base);
      }
      check('white on primary', AppColors.white, p.primary, p.background);
      check('white on live', AppColors.white, p.live, p.background);
      expect(problems, isEmpty);
    });
  }

  test('floating liquid glass can be read over anything', () {
    for (final p in [AppPalette.liquidLight, AppPalette.liquidDark]) {
      final m = LiquidLens.matrix(dark: p.brightness == Brightness.dark);
      for (final behind in [
        for (final r in [0.0, 1.0])
          for (final g in [0.0, 1.0])
            for (final b in [0.0, 1.0]) [r, g, b],
      ]) {
        double seen(int row) => (m[row * 5] * behind[0] +
                m[row * 5 + 1] * behind[1] +
                m[row * 5 + 2] * behind[2] +
                m[row * 5 + 4] / 255)
            .clamp(0, 1);
        final pane = Color.alphaBlend(
          p.sheet.withValues(alpha: LiquidLens.tint),
          Color.from(alpha: 1, red: seen(0), green: seen(1), blue: seen(2)),
        );
        for (final on in [pane, Color.alphaBlend(p.surface2, pane)]) {
          for (final text in [p.textPrimary, p.textSecondary, p.textMuted, p.primaryAccent, p.danger]) {
            expect(_contrast(text, on), greaterThanOrEqualTo(4.5),
                reason: '$text over $behind, ${p.brightness}');
          }
        }
      }
    }
  });

  test('the saved appearance survives a restart, and junk is ignored', () {
    for (final mode in ThemeMode.values) {
      for (final look in AppLook.values) {
        final saved = Appearance(mode: mode, look: look).encode();
        expect(Appearance.decode(saved).mode, mode);
        expect(Appearance.decode(saved).look, look);
      }
    }
    // Written by the versions that had one glass look.
    expect(Appearance.decode('dark,glass').look, AppLook.frosted);
    expect(Appearance.decode(null).mode, ThemeMode.system);
    expect(Appearance.decode('nonsense').look, AppLook.solid);
  });

  testWidgets('changing the theme redraws the screen that is open', (tester) async {
    // Text measured before its font arrives would be painted at another size.
    await tester.runAsync(() async {
      for (final _ in [AppTypography.display, AppTypography.h1, AppTypography.h2, AppTypography.h3,
          AppTypography.body, AppTypography.bodyMedium, AppTypography.label, AppTypography.brand]) {}
      await GoogleFonts.pendingFonts();
    });
    final container = ProviderContainer(
      overrides: [tokenStorageProvider.overrideWithValue(MemoryTokenStorage())],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(container: container, child: const DeltaApp()),
    );
    await tester.pumpAndSettle();
    Color? headline() =>
        tester.widget<Text>(find.byType(Text).hitTestable().first).style?.color;
    expect(headline(), AppPalette.light.textPrimary);

    container.read(appearanceProvider.notifier).setMode(ThemeMode.dark);
    await tester.pumpAndSettle();
    expect(headline(), AppPalette.dark.textPrimary);

    container.read(appearanceProvider.notifier).setLook(AppLook.frosted);
    await tester.pumpAndSettle();
    expect(headline(), AppPalette.glassDark.textPrimary);
    // One for the page itself, under the one of the screen.
    expect(find.byType(GlassBackdrop), findsNWidgets(2));

    container.read(appearanceProvider.notifier).setLook(AppLook.liquid);
    await tester.pumpAndSettle();
    expect(AppColors.palette, AppPalette.liquidDark);
    expect(headline(), AppPalette.liquidDark.textPrimary);
    container.read(appearanceProvider.notifier).setLook(AppLook.frosted);

    // Following the phone again.
    container.read(appearanceProvider.notifier).setMode(ThemeMode.system);
    tester.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    addTearDown(tester.platformDispatcher.clearPlatformBrightnessTestValue);
    await tester.pumpAndSettle();
    expect(headline(), AppPalette.glassLight.textPrimary);
    expect(tester.takeException(), isNull);
  });

  testWidgets('the photo on screen stays until the next one is ready', (tester) async {
    late StateSetter update;
    var url = 'https://photos.test/1.jpg';
    await tester.pumpWidget(
      MaterialApp(
        home: StatefulBuilder(
          builder: (_, setState) {
            update = setState;
            return NetworkPhoto(url, fallback: const Text('A'));
          },
        ),
      ),
    );
    expect(find.text('A'), findsOneWidget);

    // Nothing is fetched in tests, so play the part of the image loader.
    Widget frame(int? frame) {
      final image = tester.widget<Image>(find.byType(Image));
      return image.frameBuilder!(
        tester.element(find.byType(Image)),
        const Text('photo'),
        frame,
        false,
      );
    }

    bool showsInitial(Widget built) =>
        built is Stack && built.children.any((w) => w is Text && w.data == 'A');

    expect(showsInitial(frame(null)), isTrue);
    expect(showsInitial(frame(0)), isFalse);
    update(() => url = 'https://photos.test/2.jpg');
    expect(showsInitial(frame(null)), isFalse);
    await tester.pumpWidget(const SizedBox());
  });
}
