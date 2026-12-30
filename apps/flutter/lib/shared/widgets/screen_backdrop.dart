import 'package:material_ui/material_ui.dart';
import 'package:flutter/services.dart';

import '../../core/theme/app_colors.dart';

enum BackdropTone { pink, live, delt }

/// A screen lit from above by the colour of its mood.
///
/// Under an [AppBar], set `extendBodyBehindAppBar` on the scaffold so the light
/// starts at the top of the screen.
class ScreenBackdrop extends StatelessWidget {
  const ScreenBackdrop({
    super.key,
    required this.child,
    this.tone = BackdropTone.pink,
    this.underNavBar = false,
  });

  final Widget child;
  final BackdropTone tone;

  /// Lets a scrolling [child] pass under the tab bar. It then has to keep its
  /// end clear with [navBarSpace].
  final bool underNavBar;

  static double navBarSpace(BuildContext context) => MediaQuery.paddingOf(context).bottom;

  @override
  Widget build(BuildContext context) {
    final content = SizedBox.expand(child: SafeArea(bottom: !underNavBar, child: child));
    final light = switch (tone) {
      BackdropTone.pink => AppColors.primaryGlow,
      BackdropTone.live => AppColors.liveGlow,
      BackdropTone.delt => AppColors.deltGlow,
    };
    // Without an AppBar nothing else restores the status bar icons after a
    // full-screen photo or call.
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: AppColors.overlayStyle,
      child: AppColors.isGlass
          ? GlassBackdrop(tone: tone, child: content)
          : DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  stops: const [0, 0.42],
                  colors: [light, AppColors.background],
                ),
              ),
              child: content,
            ),
    );
  }
}

/// Soft pools of the three brand colours, for glass to sit on. The colour of
/// the screen's mood takes the largest one.
class GlassBackdrop extends StatelessWidget {
  const GlassBackdrop({super.key, required this.child, this.tone = BackdropTone.pink});

  final Widget child;
  final BackdropTone tone;

  @visibleForTesting
  static List<Color> pools({required bool dark}) => dark
      ? const [Color(0xFF541730), Color(0xFF2F1F63), Color(0xFF422A0C)]
      : const [Color(0xFFFFB3C7), Color(0xFFCBB8FF), Color(0xFFFFDCA3)];

  @override
  Widget build(BuildContext context) {
    final [rose, violet, marigold] = pools(dark: AppColors.isDark);
    final [first, second, third] = switch (tone) {
      BackdropTone.pink => [rose, violet, marigold],
      BackdropTone.live => [violet, rose, marigold],
      BackdropTone.delt => [marigold, rose, violet],
    };
    return ColoredBox(
      color: AppColors.background,
      child: _pool(
        first,
        const Alignment(-0.9, -0.95),
        1.25,
        _pool(second, const Alignment(1.2, 0.05), 1.0, _pool(third, const Alignment(-0.8, 1.05), 0.95, child)),
      ),
    );
  }

  Widget _pool(Color color, Alignment center, double radius, Widget child) {
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: RadialGradient(
          center: center,
          radius: radius,
          colors: [color, color.withValues(alpha: 0)],
        ),
      ),
      child: child,
    );
  }
}
