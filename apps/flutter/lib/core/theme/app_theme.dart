import 'package:material_ui/material_ui.dart';

import '../../shared/widgets/screen_backdrop.dart';
import 'app_colors.dart';
import 'app_spacing.dart';
import 'app_typography.dart';

/// The Material theme for the current [AppColors.palette].
ThemeData buildDeltaTheme() {
  final scheme = ColorScheme.fromSeed(
    seedColor: AppColors.primary,
    brightness: AppColors.palette.brightness,
    // Also used for text buttons and cursors, so it has to be readable.
    primary: AppColors.primaryAccent,
    secondary: AppColors.liveDim,
    surface: AppColors.sheet,
    onSurface: AppColors.textPrimary,
    onSurfaceVariant: AppColors.textSecondary,
    error: AppColors.danger,
  );

  return ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    fontFamily: AppTypography.body.fontFamily,
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        backgroundColor: AppColors.primary,
        foregroundColor: AppColors.white,
        textStyle: AppTypography.h3,
      ),
    ),
    // Glass screens are see-through down to the backdrop behind each page.
    scaffoldBackgroundColor: AppColors.isGlass ? Colors.transparent : AppColors.background,
    pageTransitionsTheme: AppColors.isGlass ? _glassTransitions : null,
    appBarTheme: AppBarTheme(
      backgroundColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
      surfaceTintColor: Colors.transparent,
      foregroundColor: AppColors.textPrimary,
      systemOverlayStyle: AppColors.overlayStyle,
      titleTextStyle: AppTypography.h3,
      centerTitle: false,
    ),
    dividerTheme: DividerThemeData(
      color: AppColors.surface3,
      thickness: 0.8,
      space: 1,
    ),
    dialogTheme: DialogThemeData(
      backgroundColor: AppColors.sheet,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.lg),
      ),
    ),
    popupMenuTheme: PopupMenuThemeData(
      color: AppColors.sheet,
      surfaceTintColor: Colors.transparent,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadius.md)),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: AppColors.sheet,
      surfaceTintColor: Colors.transparent,
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      backgroundColor: AppColors.isDark ? const Color(0xFF4A3843) : AppColors.ink,
      contentTextStyle: AppTypography.body.copyWith(color: AppColors.white),
      actionTextColor: const Color(0xFFFFA9BC),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AppRadius.md),
      ),
    ),
  );
}

final _glassTransitions = PageTransitionsTheme(
  builders: {
    for (final MapEntry(:key, :value) in const PageTransitionsTheme().builders.entries)
      key: _GlassPageTransitionsBuilder(value),
  },
);

/// Gives every page its own opaque glass backdrop, so two see-through pages
/// never show through each other while one replaces the other.
class _GlassPageTransitionsBuilder extends PageTransitionsBuilder {
  const _GlassPageTransitionsBuilder(this._platform);

  final PageTransitionsBuilder _platform;

  @override
  Duration get transitionDuration => _platform.transitionDuration;

  @override
  Duration get reverseTransitionDuration => _platform.reverseTransitionDuration;

  @override
  DelegatedTransitionBuilder? get delegatedTransition => _platform.delegatedTransition;

  @override
  Widget buildTransitions<T>(
    PageRoute<T> route,
    BuildContext context,
    Animation<double> animation,
    Animation<double> secondaryAnimation,
    Widget child,
  ) {
    return _platform.buildTransitions(
      route,
      context,
      animation,
      secondaryAnimation,
      GlassBackdrop(child: child),
    );
  }
}
